/**
 * One command from a repository to a scored report (HOK-3552).
 *
 * For a repository that is in no corpus it runs, in order:
 *
 *   plan       visibility and consent, the training check, the window, a one-repo manifest
 *   enumerate  `corpus-enumerate`: a blobless clone and the merged PRs of the window
 *   backfill   `corpus-backfill`: every blob, so diffs are read locally
 *   ci, evidence, timeline
 *              `corpus-features --step …`: what was knowable at each merge
 *   extract    `corpus-features --step extract`: merge-time features
 *   score      the data pipeline's `rework_risk.py score` (HOK-3549)
 *   report     `report --report-v2 --retrospective-scores …`: `arbiter_report/v2`
 *
 * Outcome labels are not a step. The report scan derives them itself, with the
 * same corrective-rework detection it uses for any pinned head.
 *
 * - Resumable and safe to re-run: `<out>/scored-report-state.json` records each
 *   step. A finished step whose output exists is skipped. The scorer caches
 *   every answer it paid for, so a re-run makes no new model requests.
 * - Two models (HOK-3722). `--model` ending in `.json` is the fine-tuned model's
 *   manifest, the one the live Check serves, so a report and its repo's Check
 *   come from the same model. Anything else is a fitted `rework-risk/0.2.0` file.
 *   An `--out` scored with one model is never scored again with the other.
 * - Private repositories: the run stops before anything is collected unless a
 *   consent record for this repository is supplied (HOK-3550), and only the
 *   fine-tuned model scores them: 0.2.0 sends PR text to a provider the
 *   disclosure does not name.
 * - Training and held-out repositories are refused, with one reason for both.
 *   For the fine-tuned model the scorer also checks the manifest's own training
 *   list, before anything is collected.
 * - Raw titles, bodies and diffs stay under `<out>/corpus/` and the scorer's
 *   cache. `<out>` must be outside any git work tree. The scores file and the
 *   report carry numbers and hashes only.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { oneRepoManifest } from '../corpus/manifest.js';
import { repoKey } from '../repo-identity.js';
import type { MembershipCheck } from '../retrospective/precomputed.js';

export const SCORED_REPORT_VERSION = '0.1.0';
export const SCORED_REPORT_STEPS = [
  'plan',
  'enumerate',
  'backfill',
  'ci',
  'evidence',
  'timeline',
  'extract',
  'score',
  'report',
] as const;
export type ScoredReportStep = (typeof SCORED_REPORT_STEPS)[number];
/** The target and horizon both Rework Risk models were trained for. A scores file for anything else is refused. */
export const SCORED_REPORT_TARGET = 'cr-0.2.0';
export const SCORED_REPORT_HORIZON_DAYS = 30;
export const SCORED_REPORT_DEFAULTS = Object.freeze({
  lookbackDays: 365,
  maxPrs: 2000,
  /** What `hokusai-scan report-scored` uses: the window ends one horizon before the clock. */
  minAgeDays: SCORED_REPORT_HORIZON_DAYS,
});

const DAY_MS = 86_400_000;
const REPO = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

export interface ScoredStepState {
  status: 'done' | 'failed' | 'partial';
  wall_ms: number;
  exit_code?: number;
  detail?: string;
  at: string;
}
export interface ScoredReportPlan {
  visibility: 'public' | 'private';
  /** The window the report covers starts `lookback_days` before `as_of`. */
  lookback_days: number;
  /** It ends this many days before `as_of`. Absent in older state files: 0. */
  min_age_days?: number;
  /** Merged PRs GitHub counts in that window, on any branch. An upper bound on the report's PRs. */
  merged_prs_in_window: number;
  /**
   * The corpus window, in whole UTC days around the report's window. Collection only: the
   * scorer reads the report's window itself (`scoredReportWindow`), so it pays for no PR
   * the report leaves out.
   */
  collect_from: string;
  collect_until: string;
}
export interface ScoredReportState {
  version: string;
  repo: string;
  as_of: string;
  requested: {
    lookback_days: number;
    /** Absent in older state files: 0. */
    min_age_days?: number;
    max_prs: number;
    target: string;
    horizon_days: number;
  };
  plan: ScoredReportPlan | null;
  steps: Partial<Record<ScoredReportStep, ScoredStepState>>;
  /** What scoring cost: the cost of the window's readings, over every run. `spent_usd` and `window_usd` are equal. */
  scoring: {
    scores_sha256: string;
    rows: number;
    spent_usd: number;
    window_usd: number;
    model_file_sha256: string | null;
    /** The model that scored the report, e.g. `rework-risk/0.3.0`. Absent in older state files. */
    model_version?: string | null;
    /** The fine-tuned model's base model. Null for 0.2.0. */
    base_model?: string | null;
    /** The window's cost divided by the PRs it scored: what a quote is checked against (HOK-3743). */
    usd_per_pr?: number | null;
    /** `list` for the fine-tuned model on Tinker, `batch` for 0.2.0's reader. */
    pricing?: string | null;
    /** The disclosure a private repository's consent was given under. Null for a public one. */
    disclosure_version?: string | null;
  } | null;
  totals: { wall_ms: number; cost_usd: number };
}

export interface CommandResult {
  exitCode: number;
  stderrTail: string;
}
export interface ScoredReportDeps {
  /** Whether GitHub says the repository is private. Throws when it cannot be read. */
  visibility(repo: string): 'public' | 'private';
  /** Merged PRs between two instants, on any branch. */
  countMergedPrs(repo: string, from: Date, until: Date): number;
  /** Runs one `hokusai-scan` command. Its whole stderr is appended to `logPath` when given. */
  runCli(args: readonly string[], logPath?: string): CommandResult;
  /** Runs the data pipeline's scorer with the arguments after `score`. Exit 2: stopped at the cap, resumable. */
  runScorer(args: readonly string[], logPath?: string): CommandResult;
  /**
   * Whether the fine-tuned model trained on this repository, from the manifest's hashed list
   * (`rework_risk.py overlap`). Throws when it cannot tell. Never lists other repositories.
   */
  trainedOn?(repo: string, model: string): boolean;
  insideGitWorkTree(dir: string): boolean;
  now(): number;
  log(line: string): void;
}
export interface ScoredReportOptions {
  repo: string;
  outDir: string;
  asOf: string;
  lookbackDays?: number;
  /** The window ends this many days before `asOf`, so every PR in it can have an outcome. Default 0. */
  minAgeDays?: number;
  maxPrs?: number;
  /** The most the report's readings may cost, in dollars, over every run into this directory. */
  capUsd: number;
  /** The fitted 0.2.0 model file, or the fine-tuned model's manifest (`.json`). */
  model: string;
  /** Consent record for a private repository (HOK-3550). */
  consent?: string;
  /** Repos in the training data or the held-out slice. */
  exclusion: MembershipCheck;
  /** The same lists as files, for the report scan's own check. */
  exclusionArgs: readonly string[];
  /** Re-run steps that already finished. Paid readings are still read from the scorer's cache. */
  force?: boolean;
  /** Stop after scoring; the caller runs the report scan itself. */
  report?: boolean;
}

/** The run cannot go ahead as asked. Nothing was collected or sent. */
export class ScoredReportRefusal extends Error {
  constructor(
    readonly code:
      | 'invalid_repo'
      | 'in_training_or_holdout'
      | 'membership_unverifiable'
      | 'consent_required'
      | 'consent_invalid'
      | 'private_needs_fine_tuned'
      | 'out_inside_git'
      | 'state_mismatch'
      | 'invalid_option',
    message: string,
  ) {
    super(message);
    this.name = 'ScoredReportRefusal';
  }
}

export const scoredReportPaths = (outDir: string, repo: string) => {
  const corpus = join(outDir, 'corpus');
  return {
    state: join(outDir, 'scored-report-state.json'),
    manifest: join(outDir, 'manifest.json'),
    corpus,
    repoDir: join(corpus, repo.replace('/', '__')),
    scoreCache: join(outDir, 'score-cache'),
    scores: join(outDir, 'scores.json'),
    report: join(outDir, 'report.json'),
    /** One file per step, `<step>.log`: the step's whole stderr, every run appended. */
    logs: join(outDir, 'logs'),
  };
};

/**
 * The PRs a report covers, as the scorer's `--from` and `--until` arguments. The report scan
 * keeps merges from `lookback_days` to `min_age_days` before `as_of`, both ends included, to
 * the second. The scorer keeps `from <= merged < until`, so `until` is one second past the end.
 */
export function scoredReportWindow(
  asOf: string,
  plan: Pick<ScoredReportPlan, 'lookback_days' | 'min_age_days'>,
): { from: string; until: string } {
  const asOfSeconds = Math.floor(Date.parse(asOf) / 1000);
  const second = (s: number) =>
    new Date(s * 1000).toISOString().replace('.000Z', 'Z');
  return {
    from: second(asOfSeconds - plan.lookback_days * 86_400),
    until: second(asOfSeconds - (plan.min_age_days ?? 0) * 86_400 + 1),
  };
}

/**
 * The longest lookback, up to `maxDays`, whose merged-PR count fits `maxPrs`.
 * The count only grows with the window, so a binary search finds it. `minDays`
 * is the shortest lookback that holds any window at all.
 */
export function chooseLookback(
  maxDays: number,
  maxPrs: number,
  count: (days: number) => number,
  minDays = 1,
): { days: number; prs: number } {
  const whole = count(maxDays);
  if (whole <= maxPrs) return { days: maxDays, prs: whole };
  let low = minDays;
  let lowCount = count(minDays);
  let high = maxDays;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    const n = count(mid);
    if (n <= maxPrs) {
      low = mid;
      lowCount = n;
    } else high = mid;
  }
  return { days: low, prs: lowCount };
}

/** The minimum consent record the scorer accepts (HOK-3549). Checked here so a refusal comes before any collection. */
export function checkConsentRecord(repo: string, bytes: string): void {
  let record: unknown;
  try {
    record = JSON.parse(bytes);
  } catch {
    throw new ScoredReportRefusal(
      'consent_invalid',
      'the consent record is not valid JSON',
    );
  }
  const r = record as Record<string, unknown>;
  if (
    !record ||
    typeof record !== 'object' ||
    ['who', 'repo', 'when', 'disclosure_version'].some(
      (key) => typeof r[key] !== 'string' || !r[key].trim(),
    )
  )
    throw new ScoredReportRefusal(
      'consent_invalid',
      'the consent record needs who, repo, when and disclosure_version',
    );
  if (repoKey(r.repo as string) !== repoKey(repo))
    throw new ScoredReportRefusal(
      'consent_invalid',
      'the consent record is for another repository',
    );
  if (
    !/(?:Z|[+-]\d{2}:\d{2})$/.test(r.when as string) ||
    !Number.isFinite(Date.parse(r.when as string))
  )
    throw new ScoredReportRefusal(
      'consent_invalid',
      'the consent record needs an ISO 8601 time with an offset',
    );
}

/** Arguments for the `report` command that turn a scores file into `arbiter_report/v2`. */
export function scoredReportScanArgs(input: {
  repo: string;
  asOf: string;
  lookbackDays: number;
  /** The window ends this many days before `asOf`. Default 0. */
  minAgeDays?: number;
  maxPrs: number;
  scores: string;
  scoresSha256: string;
  exclusionArgs: readonly string[];
  out: string;
  target?: string;
  horizonDays?: number;
  /** Where the scan checkpoints, so a re-run resumes. Absent: the scan keeps no state. */
  stateDir?: string;
}): string[] {
  return [
    // The corpus steps follow the default branch, so the scan runs in direct mode over the same merges.
    'report',
    input.repo,
    '--integration-mode',
    'direct',
    '--as-of',
    input.asOf,
    '--lookback-days',
    String(input.lookbackDays),
    // The scan otherwise clamps a longer window to 730 days and reports on part of the scores.
    '--max-lookback-days',
    String(Math.max(730, input.lookbackDays)),
    ...(input.minAgeDays ? ['--min-age-days', String(input.minAgeDays)] : []),
    '--max-prs',
    String(input.maxPrs),
    '--report-v2',
    '--retrospective-scores',
    input.scores,
    '--retrospective-scores-sha256',
    input.scoresSha256,
    '--retrospective-target',
    input.target ?? SCORED_REPORT_TARGET,
    '--retrospective-horizon',
    String(input.horizonDays ?? SCORED_REPORT_HORIZON_DAYS),
    ...input.exclusionArgs,
    '--out',
    input.out,
    ...(input.stateDir ? ['--state-dir', input.stateDir] : ['--no-state']),
    '--wait-on-rate-limit',
  ];
}

const sha256File = (path: string) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

/** Whether `--model` is the fine-tuned model's manifest rather than a fitted 0.2.0 file. */
export const isFineTunedModel = (model: string) => model.endsWith('.json');

/** Exit code 0: finished. 2: scoring stopped at the cap; run again with the same `--out` to resume. 1: a step failed. */
export function runScoredReport(
  opts: ScoredReportOptions,
  deps: ScoredReportDeps,
): { exitCode: 0 | 1 | 2; state: ScoredReportState } {
  const repo = opts.repo;
  if (!REPO.test(repo))
    throw new ScoredReportRefusal(
      'invalid_repo',
      'expected a GitHub owner/name',
    );
  const asOfMs = Date.parse(opts.asOf);
  const lookbackDays = opts.lookbackDays ?? SCORED_REPORT_DEFAULTS.lookbackDays;
  const maxPrs = opts.maxPrs ?? SCORED_REPORT_DEFAULTS.maxPrs;
  const minAgeDays = opts.minAgeDays ?? 0;
  if (!Number.isFinite(asOfMs))
    throw new ScoredReportRefusal(
      'invalid_option',
      'as-of must be an ISO 8601 time',
    );
  if (
    !Number.isInteger(lookbackDays) ||
    lookbackDays < 1 ||
    !Number.isInteger(maxPrs) ||
    maxPrs < 1 ||
    !Number.isInteger(minAgeDays) ||
    minAgeDays < 0 ||
    minAgeDays >= lookbackDays
  )
    throw new ScoredReportRefusal(
      'invalid_option',
      'lookback days and max PRs must be positive whole numbers, and the minimum age a whole number of days shorter than the lookback',
    );
  if (!Number.isFinite(opts.capUsd) || opts.capUsd < 0)
    throw new ScoredReportRefusal(
      'invalid_option',
      'the spending cap must be a non-negative number of dollars',
    );
  const asOf = new Date(asOfMs).toISOString();
  // One reason for training and held-out repos, so the refusal says nothing about which a repo is.
  if (opts.exclusion.size === 0)
    throw new ScoredReportRefusal(
      'membership_unverifiable',
      'no training exclusion list was supplied, so the repository cannot be shown to be unseen',
    );
  const inTraining = () =>
    new ScoredReportRefusal(
      'in_training_or_holdout',
      `${repo} is in the training or held-out data and cannot be reported as unseen`,
    );
  if (opts.exclusion.has(repo)) throw inTraining();
  const fineTuned = isFineTunedModel(opts.model);
  if (fineTuned) {
    // The fine-tuned model trained on 187 repos, which no corpus manifest here lists in full.
    if (!deps.trainedOn)
      throw new ScoredReportRefusal(
        'membership_unverifiable',
        "the fine-tuned model's training list cannot be checked, so the repository cannot be shown to be unseen",
      );
    let trained: boolean;
    try {
      trained = deps.trainedOn(repo, opts.model);
    } catch (error) {
      throw new ScoredReportRefusal(
        'membership_unverifiable',
        `the fine-tuned model's training list cannot be checked: ${(error as Error).message}`,
      );
    }
    if (trained) throw inTraining();
  }
  mkdirSync(opts.outDir, { recursive: true });
  if (deps.insideGitWorkTree(opts.outDir))
    throw new ScoredReportRefusal(
      'out_inside_git',
      '--out holds PR text and must be outside any git work tree',
    );

  const paths = scoredReportPaths(opts.outDir, repo);
  const requested = {
    lookback_days: lookbackDays,
    min_age_days: minAgeDays,
    max_prs: maxPrs,
    target: SCORED_REPORT_TARGET,
    horizon_days: SCORED_REPORT_HORIZON_DAYS,
  };
  const state: ScoredReportState = existsSync(paths.state)
    ? (JSON.parse(readFileSync(paths.state, 'utf8')) as ScoredReportState)
    : {
        version: SCORED_REPORT_VERSION,
        repo,
        as_of: asOf,
        requested,
        plan: null,
        steps: {},
        scoring: null,
        totals: { wall_ms: 0, cost_usd: 0 },
      };
  if (
    repoKey(state.repo) !== repoKey(repo) ||
    state.as_of !== asOf ||
    // A state file written before the window could end early has no minimum age: 0.
    JSON.stringify(
      { ...state.requested, min_age_days: state.requested.min_age_days ?? 0 },
      Object.keys(requested).sort(),
    ) !== JSON.stringify(requested, Object.keys(requested).sort())
  )
    // Another repository, clock or window is another run; their outputs never mix.
    throw new ScoredReportRefusal(
      'state_mismatch',
      `${paths.state} belongs to ${state.repo} as of ${state.as_of} with other settings; use a new --out`,
    );
  const save = () => {
    state.totals = {
      wall_ms: Object.values(state.steps).reduce(
        (sum, step) => sum + step.wall_ms,
        0,
      ),
      cost_usd: state.scoring?.spent_usd ?? 0,
    };
    writeFileSync(paths.state, `${JSON.stringify(state, null, 2)}\n`);
  };
  const stamp = () => new Date(deps.now()).toISOString();
  const finished = (step: ScoredReportStep, output: string) =>
    !opts.force && state.steps[step]?.status === 'done' && existsSync(output);

  // plan: decided once and kept, so a resumed run covers the same window.
  if (!state.plan || !finished('plan', paths.manifest)) {
    const started = deps.now();
    const visibility = deps.visibility(repo);
    if (visibility === 'private') {
      if (!fineTuned)
        throw new ScoredReportRefusal(
          'private_needs_fine_tuned',
          `${repo} is private: only the fine-tuned model may score it, under a consent record (HOK-3722)`,
        );
      if (!opts.consent)
        throw new ScoredReportRefusal(
          'consent_required',
          `${repo} is private: scoring sends PR text to a model provider and needs the owner's consent record (--consent)`,
        );
      let bytes: string;
      try {
        bytes = readFileSync(opts.consent, 'utf8');
      } catch {
        throw new ScoredReportRefusal(
          'consent_invalid',
          'the consent record cannot be read',
        );
      }
      checkConsentRecord(repo, bytes);
    }
    const until = new Date(asOfMs - minAgeDays * DAY_MS);
    const chosen = state.plan
      ? { days: state.plan.lookback_days, prs: state.plan.merged_prs_in_window }
      : chooseLookback(
          lookbackDays,
          maxPrs,
          (days) =>
            deps.countMergedPrs(repo, new Date(asOfMs - days * DAY_MS), until),
          minAgeDays + 1,
        );
    if (chosen.days < lookbackDays)
      deps.log(
        `window shortened to start ${chosen.days} days back: from ${lookbackDays} days back it holds more than ${maxPrs} merged PRs`,
      );
    const manifest = oneRepoManifest(repo, {
      from: new Date(asOfMs - chosen.days * DAY_MS),
      until,
    });
    writeFileSync(paths.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    state.plan = {
      visibility,
      lookback_days: chosen.days,
      min_age_days: minAgeDays,
      merged_prs_in_window: chosen.prs,
      collect_from: `${manifest.window.merged_from}T00:00:00Z`,
      collect_until: `${manifest.window.merged_until}T00:00:00Z`,
    };
    state.steps.plan = {
      status: 'done',
      wall_ms: deps.now() - started,
      at: stamp(),
    };
    save();
  }
  const plan = state.plan;
  const scorerWindow = scoredReportWindow(state.as_of, plan);
  // A consent record can be withdrawn between runs: a private repository needs it on every run.
  if (plan.visibility === 'private' && !opts.consent)
    throw new ScoredReportRefusal(
      'consent_required',
      `${repo} is private: scoring needs the owner's consent record (--consent)`,
    );
  if (plan.visibility === 'private' && !fineTuned)
    throw new ScoredReportRefusal(
      'private_needs_fine_tuned',
      `${repo} is private: only the fine-tuned model may score it (HOK-3722)`,
    );
  // One report, one model: scores from another model file are never extended or mixed in.
  const modelSha256 = existsSync(opts.model) ? sha256File(opts.model) : null;
  if (
    modelSha256 &&
    state.scoring?.model_file_sha256 &&
    state.scoring.model_file_sha256 !== modelSha256
  )
    throw new ScoredReportRefusal(
      'state_mismatch',
      `${paths.state} was scored with another model file; use a new --out`,
    );

  const corpusArgs = [
    '--manifest',
    paths.manifest,
    '--cache-dir',
    paths.corpus,
    '--repo',
    repo,
  ];
  const features = (step: string) => [
    'corpus-features',
    ...corpusArgs,
    '--step',
    step,
    '--ci-capture-from',
    plan.collect_from,
  ];
  const collect: [ScoredReportStep, string[], string][] = [
    [
      'enumerate',
      ['corpus-enumerate', ...corpusArgs],
      join(paths.repoDir, 'enumeration.json'),
    ],
    [
      'backfill',
      ['corpus-backfill', ...corpusArgs],
      join(paths.repoDir, 'repo.git'),
    ],
    ['ci', features('ci'), paths.repoDir],
    ['evidence', features('evidence'), join(paths.repoDir, 'feature-evidence')],
    ['timeline', features('timeline'), join(paths.repoDir, 'feature-evidence')],
    ['extract', features('extract'), join(paths.repoDir, 'features.jsonl.gz')],
  ];
  const run = (
    step: ScoredReportStep,
    output: string,
    exec: (logPath: string) => CommandResult,
    partialOn: number | null = null,
  ): 'done' | 'failed' | 'partial' => {
    deps.log(`${step} ${repo}`);
    const started = deps.now();
    const result = exec(join(paths.logs, `${step}.log`));
    const status =
      result.exitCode === 0 && existsSync(output)
        ? 'done'
        : result.exitCode === partialOn
          ? 'partial'
          : 'failed';
    state.steps[step] = {
      status,
      wall_ms:
        (state.steps[step]?.status === 'partial'
          ? state.steps[step].wall_ms
          : 0) +
        (deps.now() - started),
      exit_code: result.exitCode,
      at: stamp(),
      ...(status === 'done' ? {} : { detail: result.stderrTail.slice(-400) }),
    };
    save();
    return status;
  };
  for (const [step, args, output] of collect) {
    if (finished(step, output)) continue;
    if (run(step, output, (log) => deps.runCli(args, log)) !== 'done')
      return { exitCode: 1, state };
    // Later steps were built on this one's output.
    for (const later of SCORED_REPORT_STEPS.slice(
      SCORED_REPORT_STEPS.indexOf(step) + 1,
    ))
      delete state.steps[later];
    save();
  }

  if (!finished('score', paths.scores)) {
    interface ScoresHeader {
      model_file_sha256?: string;
      unresolved_readings?: number;
      model?: { model_version?: string; base_model?: string };
      consent?: { disclosure_version?: string } | null;
      spend?: {
        window_usd?: number;
        reservation_usd_per_row?: number;
        usd_per_pr?: number;
        rows_scored?: number;
        pricing?: string;
      };
    }
    const readHeader = (): { header: ScoresHeader; rows: number } | null => {
      if (!existsSync(paths.scores)) return null;
      const file = JSON.parse(readFileSync(paths.scores, 'utf8')) as {
        header: ScoresHeader;
        rows: unknown[];
      };
      return { header: file.header, rows: file.rows.length };
    };
    const hasCache =
      existsSync(paths.scoreCache) && readdirSync(paths.scoreCache).length > 0;
    // The cap is for the report, not for one pass. The scorer reserves more per reading than
    // a reading costs, so it stops early and is run again with what is left of the cap.
    for (;;) {
      const before = readHeader();
      // Readings already paid for with no scores file to say what they cost: a pass that
      // buys nothing settles them first.
      const passCap = before
        ? Math.max(0, opts.capUsd - (before.header.spend?.window_usd ?? 0))
        : hasCache
          ? 0
          : opts.capUsd;
      const status = run(
        'score',
        paths.scores,
        (log) =>
          deps.runScorer(
            [
              '--repo',
              repo,
              '--visibility',
              plan.visibility,
              ...(opts.consent ? ['--consent', opts.consent] : []),
              '--corpus',
              paths.corpus,
              '--model',
              opts.model,
              '--from',
              scorerWindow.from,
              '--until',
              scorerWindow.until,
              '--cache-dir',
              paths.scoreCache,
              '--cap-usd',
              String(passCap),
              '--out',
              paths.scores,
            ],
            log,
          ),
        2,
      );
      // The scorer writes what it has even when it stops at the cap.
      const after = status === 'failed' ? null : readHeader();
      if (after) {
        const paid = after.header.spend?.window_usd ?? 0;
        const spend = after.header.spend ?? {};
        state.scoring = {
          scores_sha256: sha256File(paths.scores),
          rows: after.rows,
          spent_usd: paid,
          window_usd: paid,
          model_file_sha256: after.header.model_file_sha256 ?? null,
          model_version: after.header.model?.model_version ?? null,
          base_model: after.header.model?.base_model ?? null,
          usd_per_pr:
            spend.usd_per_pr ?? (after.rows > 0 ? paid / after.rows : null),
          pricing: spend.pricing ?? null,
          disclosure_version: after.header.consent?.disclosure_version ?? null,
        };
        save();
        if (paid > opts.capUsd + 1e-9) {
          deps.log(
            `scoring has cost $${paid.toFixed(2)}, over the $${opts.capUsd} cap; nothing more is requested`,
          );
          return { exitCode: 2, state };
        }
      }
      if (status === 'done') break;
      if (status === 'failed' || !after) return { exitCode: 1, state };
      const left = opts.capUsd - (after.header.spend?.window_usd ?? 0);
      const progressed =
        !before ||
        (after.header.unresolved_readings ?? 0) <
          (before.header.unresolved_readings ?? Infinity);
      const reservation = after.header.spend?.reservation_usd_per_row ?? 0;
      if (!progressed || reservation <= 0 || left < reservation) {
        deps.log(
          `scoring stopped at the $${opts.capUsd} cap with ${after.header.unresolved_readings ?? '?'} readings left; a higher --cap-usd with the same --out resumes it`,
        );
        return { exitCode: 2, state };
      }
    }
    delete state.steps.report;
    save();
  }
  if (opts.report === false) return { exitCode: 0, state };

  if (!finished('report', paths.report)) {
    const args = scoredReportScanArgs({
      repo,
      asOf,
      lookbackDays: plan.lookback_days,
      minAgeDays: plan.min_age_days ?? 0,
      maxPrs,
      scores: paths.scores,
      scoresSha256: sha256File(paths.scores),
      exclusionArgs: opts.exclusionArgs,
      out: paths.report,
      // A scan of 2,000 PRs takes minutes of GitHub calls: a failed one resumes.
      stateDir: join(opts.outDir, 'scan-state'),
    });
    if (run('report', paths.report, (log) => deps.runCli(args, log)) !== 'done')
      return { exitCode: 1, state };
  }
  return { exitCode: 0, state };
}
