/**
 * The example-report batch (HOK-3515 step 2): one command that takes the
 * manifest and probe and, for every eligible repo in a batch, scans, re-scans,
 * scores, renders and reviews.
 *
 * - Resumable and safe to re-run: state lives in `<out>/batch-state.json`;
 *   a step whose output exists and whose state says done is skipped.
 * - Within GitHub rate limits: before each scan it checks the remaining
 *   budget and waits for the reset when it is below `minRateRemaining`.
 * - Versions: `<out>/run.json` records scanner, labeller, normalization,
 *   manifest and probe hashes. Model and label-definition versions are
 *   recorded once scoring exists.
 * - Unit cost: every step records wall time.
 *
 * Scoring (HOK-3552): with a model configured, each repo is first collected
 * and scored with `rework-risk/0.2.0` (the `report-scored` steps), and both
 * scans are pinned to that scores file and emit `arbiter_report/v2`. The
 * `score` step records what the readings cost. Without a model the step
 * records `unavailable` and the scans emit the descriptive v1 report.
 *
 * Rendering (HOK-2828) does not exist yet and records `unavailable`. Review
 * still reads `arbiter_report/v1` (HOK-3553), so a scored report fails
 * `schema_valid` and nothing can be published by accident.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { htmlToText, reviewExampleReport, type ExampleReviewResult } from './review.js';
import { repoKey } from '../repo-identity.js';
import type { ExampleManifest, TrainingExclusion } from './select.js';

export const EXAMPLE_BATCH_VERSION = '0.2.0';

export type StepName = 'scan' | 'rescan' | 'score' | 'render' | 'review';
export interface StepState {
  /** `partial`: scoring stopped at its spending cap and resumes on the next run. */
  status: 'done' | 'failed' | 'unavailable' | 'partial';
  wall_ms?: number;
  /** The `score` step: what its model readings cost, over every run. */
  cost_usd?: number;
  /** The `score` step: the scores file both scans are pinned to. A new one makes the scans stale. */
  scores_sha256?: string;
  exit_code?: number;
  detail?: string;
  at: string;
}
export interface RepoState {
  repo: string;
  role: string;
  steps: Partial<Record<StepName, StepState>>;
  /** Unit cost of this report: wall time of every step, and the model spend. */
  totals?: { wall_ms: number; cost_usd: number };
  review?: Pick<ExampleReviewResult, 'passed' | 'borderline' | 'borderline_reasons'> & { failed: string[] };
}
export interface BatchState {
  batch_version: string;
  batch: string;
  as_of: string;
  repos: Record<string, RepoState>;
}

export interface ProbeResultLike {
  repo: string;
  eligible: boolean;
}

/** A finished scoring run: the scores file both scans are pinned to, and the window it covers. */
export interface ScoredInputs {
  scores: string;
  scoresSha256: string;
  lookbackDays: number;
  /** The window ends this many days before the clock, as in `report-scored`. */
  minAgeDays: number;
  repoVisibility?: 'public' | 'private';
}
/** Where one scan keeps its checkpoint, so an interrupted scan resumes, and its whole stderr. */
export interface ScanFiles {
  stateDir: string;
  logPath: string;
}
export interface ScoreOutcome {
  status: 'done' | 'failed' | 'partial';
  /** Wall time of collection and scoring, over every run. */
  wallMs: number;
  /** Model spend, over every run. */
  costUsd: number;
  detail?: string;
  /** Present when `status` is `done`. */
  scored?: ScoredInputs;
}

export interface BatchDeps {
  /** Runs one report scan of `repo` at `asOf` into `outPath`. With `scored`, the scan is pinned to that scores file and emits v2. */
  runScan(repo: string, asOf: string, outPath: string, scored?: ScoredInputs, files?: ScanFiles): { exitCode: number; stderrTail: string };
  /**
   * Collects and scores `repo` under `dir`. Resumable: finished work is not
   * repeated and paid readings are not requested again. Absent: no model is
   * configured and the batch produces descriptive reports only.
   */
  runScore?(repo: string, asOf: string, dir: string, force: boolean): ScoreOutcome;
  /** Remaining GitHub API budget, or null when it cannot be read. */
  rateLimit(): { remaining: number; resetAt: number } | null;
  sleep(ms: number): void;
  now(): number;
  log(line: string): void;
}

export interface BatchOptions {
  manifest: ExampleManifest;
  probe: { as_of: string; results: ProbeResultLike[] };
  batch: string;
  /** Which roles to run; default primaries only. */
  roles?: string[];
  outDir: string;
  asOf: string;
  exclusion: TrainingExclusion;
  versions: { scanner: string };
  runInfo: Record<string, unknown>;
  minRateRemaining?: number;
  /** Re-run steps that already succeeded. */
  force?: boolean;
  /** Skip the re-scan (dry runs that measure yield and cost); review then fails rescan_reproduces. Default true. */
  rescan?: boolean;
  only?: string;
}

export const repoSlug = (repo: string): string => repo.replace('/', '__');

export function runExampleBatch(opts: BatchOptions, deps: BatchDeps): BatchState {
  mkdirSync(opts.outDir, { recursive: true });
  const statePath = join(opts.outDir, 'batch-state.json');
  const runPath = join(opts.outDir, 'run.json');
  const state: BatchState = existsSync(statePath) ? (JSON.parse(readFileSync(statePath, 'utf8')) as BatchState) : { batch_version: EXAMPLE_BATCH_VERSION, batch: opts.batch, as_of: opts.asOf, repos: {} };
  if (state.batch !== opts.batch || state.as_of !== opts.asOf) {
    // A different batch or clock is a different run; never mix their outputs.
    throw new Error(`${statePath} belongs to batch ${state.batch} as of ${state.as_of}; use a new --out for ${opts.batch} as of ${opts.asOf}`);
  }
  const save = () => writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`);
  save();
  writeFileSync(runPath, `${JSON.stringify({ batch_version: EXAMPLE_BATCH_VERSION, batch: opts.batch, as_of: opts.asOf, ...opts.runInfo }, null, 2)}\n`);

  const roles = new Set(opts.roles ?? ['primary']);
  const eligible = new Map(opts.probe.results.map((r) => [r.repo.toLowerCase(), r.eligible]));
  const targets = opts.manifest.candidates.filter((c) => c.batch === opts.batch && roles.has(c.role) && (!opts.only || repoKey(c.repo) === repoKey(opts.only)));
  const stamp = () => new Date(deps.now()).toISOString();

  for (const candidate of targets) {
    const repo = candidate.repo;
    const rs: RepoState = (state.repos[repo] ??= { repo, role: candidate.role, steps: {} });
    if (eligible.get(repo.toLowerCase()) !== true || opts.exclusion.has(repo)) {
      deps.log(`skip ${repo}: not eligible in the probe`);
      save();
      continue;
    }
    const dir = join(opts.outDir, repoSlug(repo));
    mkdirSync(dir, { recursive: true });
    const paths = { scan: join(dir, 'report.json'), rescan: join(dir, 'rescan.json'), review: join(dir, 'review.json') };

    // Scoring comes first: both scans are pinned to its scores file.
    let scored: ScoredInputs | undefined;
    if (deps.runScore) {
      waitForRateLimit(deps, opts.minRateRemaining ?? 500);
      deps.log(`score ${repo}`);
      const outcome = deps.runScore(repo, opts.asOf, join(dir, 'scored'), opts.force === true);
      const previous = rs.steps.score?.scores_sha256;
      const sha = outcome.scored?.scoresSha256;
      rs.steps.score = { status: outcome.status, wall_ms: outcome.wallMs, cost_usd: outcome.costUsd, ...(sha ? { scores_sha256: sha } : {}), at: stamp(), ...(outcome.detail ? { detail: outcome.detail.slice(-400) } : {}) };
      // New scores make the earlier scans stale, whatever they cost.
      if (sha !== undefined && previous !== sha) { delete rs.steps.scan; delete rs.steps.rescan; }
      scored = outcome.status === 'done' ? outcome.scored : undefined;
      save();
      if (!scored) {
        deps.log(`skip scans for ${repo}: scoring is ${outcome.status}`);
        rs.totals = totalsOf(rs);
        save();
        continue;
      }
    } else {
      rs.steps.score = { status: 'unavailable', detail: 'no model configured: pass --model, --pipeline-dir and --cap-usd', at: stamp() };
    }

    for (const step of opts.rescan === false ? (['scan'] as const) : (['scan', 'rescan'] as const)) {
      if (!opts.force && rs.steps[step]?.status === 'done' && existsSync(paths[step])) continue;
      waitForRateLimit(deps, opts.minRateRemaining ?? 500);
      deps.log(`${step} ${repo}`);
      const started = deps.now();
      // Each scan has its own checkpoint: the re-scan must not reuse the scan's work.
      const result = deps.runScan(repo, opts.asOf, paths[step], scored, { stateDir: join(dir, `${step}-state`), logPath: join(dir, 'logs', `${step}.log`) });
      const ok = result.exitCode === 0 && existsSync(paths[step]);
      rs.steps[step] = { status: ok ? 'done' : 'failed', wall_ms: deps.now() - started, exit_code: result.exitCode, at: stamp(), ...(ok ? {} : { detail: result.stderrTail.slice(-400) }) };
      save();
      if (!ok) break;
    }
    // The site renders the staged report. Operators can save that HTML here
    // and rerun the batch without repeating unchanged scans.
    const pagePath = join(dir, 'report.html');
    const pageText = existsSync(pagePath) ? htmlToText(readFileSync(pagePath, 'utf8')) : undefined;
    rs.steps.render = pageText === undefined
      ? { status: 'unavailable', detail: 'no staged report.html saved', at: stamp() }
      : { status: 'done', at: stamp() };

    if (rs.steps.scan?.status === 'done') {
      const started = deps.now();
      const read = (p: string): unknown => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : undefined);
      const review = reviewExampleReport({ report: read(paths.scan), rescan: read(paths.rescan), expectedRepo: repo, exclusion: opts.exclusion, expectedVersions: { scanner: opts.versions.scanner },
        ...(pageText !== undefined ? { pageText } : {}),
        ...(scored?.repoVisibility ? { repoVisibility: scored.repoVisibility } : {}),
      });
      writeFileSync(paths.review, `${JSON.stringify(review, null, 2)}\n`);
      rs.steps.review = { status: 'done', wall_ms: deps.now() - started, at: stamp() };
      rs.review = { passed: review.passed, borderline: review.borderline, borderline_reasons: review.borderline_reasons, failed: review.checks.filter((c) => !c.passed).map((c) => c.code) };
    }
    rs.totals = totalsOf(rs);
    save();
  }
  return state;
}

const totalsOf = (rs: RepoState): { wall_ms: number; cost_usd: number } => ({
  wall_ms: Object.values(rs.steps).reduce((sum, step) => sum + (step.wall_ms ?? 0), 0),
  cost_usd: rs.steps.score?.cost_usd ?? 0,
});

function waitForRateLimit(deps: BatchDeps, minRemaining: number): void {
  const limit = deps.rateLimit();
  if (!limit || limit.remaining >= minRemaining) return;
  const waitMs = Math.max(0, limit.resetAt - deps.now()) + 5_000;
  deps.log(`rate limit: ${limit.remaining} left, waiting ${Math.ceil(waitMs / 1000)}s for the reset`);
  deps.sleep(waitMs);
}
