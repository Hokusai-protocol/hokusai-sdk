/**
 * `example-*` commands (HOK-3515).
 *
 *   example-review --report <json> --repo <owner/name> --manifest <example manifest>
 *                  [--rescan <json>] [--page <html>] [--out <json>]
 *     Exit 0 when every check passes, 1 when any fails, 2 on bad input.
 *
 *   example-batch  --manifest <example manifest> --probe <probe.json> --batch <name>
 *                  --out <dir> [--as-of <iso>] [--roles primary,swap] [--repo <owner/name>] [--force] [--no-rescan]
 *                  [--model <fitted model> --pipeline-dir <hokusai-data-pipeline> --cap-usd <dollars per repo>
 *                   [--python <bin>] [--lookback-days 365] [--max-prs 2000]]
 *     Scans, re-scans and reviews every eligible repo of the batch. Resumable.
 *     With a model, each repo is collected and scored first and the scans emit arbiter_report/v2.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { ArbiterReportV2 } from '@hokusai/core';
import { SCAN_CONTRACT } from '../contract.js';
import { DEFAULT_REPORT_POLICY } from '../report/suppression.js';
import { SCAN_VERSION } from '../version.js';
import { runExampleBatch, type ScoreOutcome } from './batch.js';
import { appendStepLog, defaultScoredReportDeps, stepTimeoutMs } from '../scored-report/cli.js';
import { SCORED_REPORT_DEFAULTS, SCORED_REPORT_HORIZON_DAYS, SCORED_REPORT_TARGET, ScoredReportRefusal, isFineTunedModel, runScoredReport, scoredReportPaths, scoredReportScanArgs } from '../scored-report/run.js';
import { FINE_TUNED_ARTIFACT_FORMAT } from '../retrospective/precomputed.js';
import { htmlToText, isExampleReportV2, reviewExampleReport } from './review.js';
import { TrainingExclusion, parseExampleManifest, type ExampleManifest } from './select.js';

/** A hung clone or API call must not stall an unattended batch; above the 2-hour rate-limit wait. */
export const EXAMPLE_COMMANDS = ['example-review', 'example-batch'] as const;

export interface ExampleCliIO {
  writeStdout(text: string): void;
  writeStderr(text: string): void;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

const OPTIONS = {
  report: { type: 'string' },
  rescan: { type: 'string' },
  page: { type: 'string' },
  consent: { type: 'string' },
  'exclude-hashes': { type: 'string' },
  repo: { type: 'string' },
  manifest: { type: 'string' },
  probe: { type: 'string' },
  batch: { type: 'string' },
  out: { type: 'string' },
  'as-of': { type: 'string' },
  roles: { type: 'string' },
  force: { type: 'boolean' },
  'no-rescan': { type: 'boolean' },
  model: { type: 'string' },
  'pipeline-dir': { type: 'string' },
  'cap-usd': { type: 'string' },
  python: { type: 'string' },
  'lookback-days': { type: 'string' },
  'min-age-days': { type: 'string' },
  'max-prs': { type: 'string' },
  'cap-usd-for': { type: 'string', multiple: true },
} as const;

const sha256File = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));

/**
 * The fine-tuned model trained on repos HOK-3612 chose from this roster, and its held-out
 * repos came from there too (HOK-3722). Its reports exclude the whole roster, one reason for both.
 */
export const FINE_TUNED_EXCLUDE_CORPUS_MANIFEST = 'fixtures/arbiter/corpus/hok-3627-candidate-roster.json';

/** Whether a v2 report was scored by the fine-tuned model. */
const scoredByFineTuned = (report: unknown): boolean =>
  isExampleReportV2(report) &&
  (report as ArbiterReportV2).retrospective.heads.some((head) => head.artifact_format === FINE_TUNED_ARTIFACT_FORMAT);

/** Corpus manifest paths are repo-relative; resolve them from the example manifest's checkout. */
export function loadExclusion(manifest: ExampleManifest, manifestPath: string, fineTuned = false): { exclusion: TrainingExclusion; paths: string[] } {
  const ex = new TrainingExclusion();
  const rels = [...manifest.exclude_corpus_manifests, ...(fineTuned && !manifest.exclude_corpus_manifests.includes(FINE_TUNED_EXCLUDE_CORPUS_MANIFEST) ? [FINE_TUNED_EXCLUDE_CORPUS_MANIFEST] : [])];
  let root = dirname(manifestPath);
  for (let i = 0; i < 6 && !rels.every((rel) => existsSync(resolve(root, rel))); i++) root = dirname(root);
  const paths = rels.map((rel) => resolve(root, rel));
  for (const path of paths) ex.addCorpusManifest(readJson(path) as { repos: { repo: string }[]; alternates: { repo: string }[] });
  return { exclusion: ex, paths };
}

export function runExampleCli(command: string, argv: readonly string[], io: ExampleCliIO): { exitCode: number } {
  if (!(EXAMPLE_COMMANDS as readonly string[]).includes(command)) {
    io.writeStderr(`error: unknown command ${command}; expected one of ${EXAMPLE_COMMANDS.join(', ')}\n`);
    return { exitCode: 2 };
  }
  let values: Partial<Record<keyof typeof OPTIONS, string | boolean | string[]>>;
  let manifest: ExampleManifest;
  let manifestPath: string;
  try {
    ({ values } = parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: false }));
    if (typeof values.manifest !== 'string') throw new Error(`${command} needs --manifest <example manifest>`);
    manifestPath = resolve(io.cwd, values.manifest);
    manifest = parseExampleManifest(readJson(manifestPath), DEFAULT_REPORT_POLICY.min_reworked_for_retrospective);
  } catch (error) {
    io.writeStderr(`error: ${(error as Error).message}\n`);
    return { exitCode: 2 };
  }
  const path = (k: keyof typeof OPTIONS) => (typeof values[k] === 'string' ? resolve(io.cwd, values[k]) : undefined);

  const holdout = path('exclude-hashes');
  const exclusionFor = (fineTuned: boolean) => {
    const loaded = loadExclusion(manifest, manifestPath, fineTuned);
    if (holdout) loaded.exclusion.addHashedList(readJson(holdout) as { salt: string; sha256: string[] });
    return loaded;
  };

  if (command === 'example-review') {
    const reportPath = path('report');
    if (!reportPath || typeof values.repo !== 'string') {
      io.writeStderr('error: example-review needs --report <json> and --repo <owner/name>\n');
      return { exitCode: 2 };
    }
    const rescanPath = path('rescan');
    const pagePath = path('page');
    const report = readJson(reportPath);
    const { exclusion } = exclusionFor(scoredByFineTuned(report));
    const repoVisibility = isExampleReportV2(report) ? githubRepoVisibility(values.repo, io.env) : undefined;
    const consentPath = path('consent');
    const result = reviewExampleReport({
      report,
      ...(repoVisibility ? { repoVisibility } : {}),
      ...(consentPath ? { consentRecord: readFileSync(consentPath, 'utf8') } : {}),
      expectedRepo: values.repo,
      exclusion,
      ...(rescanPath ? { rescan: readJson(rescanPath) } : {}),
      ...(pagePath ? { pageText: htmlToText(readFileSync(pagePath, 'utf8')) } : {}),
      expectedVersions: { scanner: SCAN_VERSION },
    });
    const out = `${JSON.stringify(result, null, 2)}\n`;
    const outPath = path('out');
    if (outPath) writeFileSync(outPath, out);
    else io.writeStdout(out);
    for (const c of result.checks) io.writeStderr(`${c.passed ? 'pass' : 'FAIL'} ${c.code}${c.detail ? `: ${c.detail}` : ''}\n`);
    io.writeStderr(`${result.passed ? (result.borderline ? 'PASSED (borderline: needs review)' : 'PASSED') : 'FAILED'}\n`);
    return { exitCode: result.passed ? 0 : 1 };
  }

  // example-batch
  const probePath = path('probe');
  const outDir = path('out');
  if (!probePath || !outDir || typeof values.batch !== 'string') {
    io.writeStderr('error: example-batch needs --probe <probe.json>, --batch <name> and --out <dir>\n');
    return { exitCode: 2 };
  }
  const probe = readJson(probePath) as { as_of: string; results: { repo: string; eligible: boolean }[] };
  const asOf = typeof values['as-of'] === 'string' ? new Date(values['as-of']).toISOString() : probe.as_of;
  const cliPath = fileURLToPath(new URL('../cli.js', import.meta.url));
  // Scoring: the three options are given together or not at all.
  const modelPath = path('model');
  const pipelineDir = path('pipeline-dir');
  const scoringGiven = [modelPath, pipelineDir, values['cap-usd']].filter((v) => v !== undefined).length;
  if (scoringGiven !== 0 && scoringGiven !== 3) {
    io.writeStderr('error: scoring needs --model, --pipeline-dir and --cap-usd together\n');
    return { exitCode: 2 };
  }
  const scoring = modelPath && pipelineDir ? { model: modelPath, pipelineDir, capUsd: Number(values['cap-usd']) } : null;
  const { exclusion, paths: exclusionPaths } = exclusionFor(!!scoring && isFineTunedModel(scoring.model));
  // Readings cost $0.013 to $0.029 a PR across repos, so one cap for all is too tight or too loose: `owner/name=dollars` overrides it.
  const capFor = new Map<string, number>();
  for (const spec of (values['cap-usd-for'] as string[] | undefined) ?? []) {
    const match = /^([^=\s]+\/[^=\s]+)=(\d+(?:\.\d+)?)$/.exec(spec);
    if (!scoring || !match) {
      io.writeStderr(`error: --cap-usd-for takes owner/name=dollars and needs scoring options; got ${spec}\n`);
      return { exitCode: 2 };
    }
    capFor.set(match[1]!.toLowerCase(), Number(match[2]));
  }
  const capOf = (repo: string) => capFor.get(repo.toLowerCase()) ?? scoring!.capUsd;
  if (scoring && (!existsSync(scoring.model) || !existsSync(join(scoring.pipelineDir, 'scripts', 'arbiter', 'rework_risk.py')) || !Number.isFinite(scoring.capUsd) || scoring.capUsd < 0)) {
    io.writeStderr('error: --model must be the fitted model file, --pipeline-dir a hokusai-data-pipeline checkout, and --cap-usd a number of dollars\n');
    return { exitCode: 2 };
  }
  const whole = (key: 'lookback-days' | 'min-age-days' | 'max-prs', fallback: number) => (typeof values[key] === 'string' ? Number(values[key]) : fallback);
  const lookbackDays = whole('lookback-days', SCORED_REPORT_DEFAULTS.lookbackDays);
  const maxPrs = whole('max-prs', SCORED_REPORT_DEFAULTS.maxPrs);
  // As in `report-scored`: the window ends one outcome horizon before the clock, so every PR in it can have an outcome.
  const minAgeDays = whole('min-age-days', SCORED_REPORT_HORIZON_DAYS);
  if (!Number.isInteger(minAgeDays) || minAgeDays < 0 || minAgeDays >= lookbackDays) {
    io.writeStderr('error: --min-age-days must be a whole number of days, shorter than --lookback-days\n');
    return { exitCode: 2 };
  }
  const exclusionArgs = exclusionPaths.flatMap((p) => ['--exclude-corpus-manifest', p]);
  if (holdout) exclusionArgs.push('--exclude-hashes', holdout);
  const env = { ...io.env };
  if (!env.GITHUB_TOKEN) {
    try {
      env.GITHUB_TOKEN = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
    } catch {
      /* the scan reports the missing token itself */
    }
  }
  const state = runExampleBatch(
    {
      manifest,
      probe,
      batch: values.batch,
      roles: typeof values.roles === 'string' ? values.roles.split(',') : ['primary'],
      outDir,
      asOf,
      exclusion,
      versions: { scanner: SCAN_VERSION },
      runInfo: {
        scanner: { package: '@hokusai/scan', version: SCAN_VERSION },
        labeller_version: SCAN_CONTRACT.labellerVersion,
        normalization_version: SCAN_CONTRACT.normalizationVersion,
        report_policy: DEFAULT_REPORT_POLICY.policy_version,
        model: scoring
          ? {
              version: isFineTunedModel(scoring.model) ? String((readJson(scoring.model) as { model_version?: unknown }).model_version) : 'rework-risk/0.2.0',
              file_sha256: sha256File(scoring.model),
            }
          : null,
        label_definition: scoring ? SCORED_REPORT_TARGET : null,
        ...(scoring ? { scoring: { cap_usd_per_repo: scoring.capUsd, ...(capFor.size ? { cap_usd_for: Object.fromEntries(capFor) } : {}), lookback_days: lookbackDays, min_age_days: minAgeDays, max_prs: maxPrs } } : {}),
        manifest_sha256: sha256File(manifestPath),
        probe_sha256: sha256File(probePath),
      },
      force: values.force === true,
      rescan: values['no-rescan'] !== true,
      ...(typeof values.repo === 'string' ? { only: values.repo } : {}),
    },
    {
      // Example repos merge PRs into the default branch (the probe's base_is_default bar), so the scan runs in direct mode.
      // One large scan can spend most of an hour's REST budget, so scans wait out rate limits rather than lose their work.
      // A scored scan is the `report-scored` report step: same window, a checkpoint to resume from, and a limit that grows with the window.
      runScan: (repo, at, outPath, scored, files) => {
        const args = scored
          ? scoredReportScanArgs({ repo, asOf: at, lookbackDays: scored.lookbackDays, minAgeDays: scored.minAgeDays, maxPrs, scores: scored.scores, scoresSha256: scored.scoresSha256, exclusionArgs, out: outPath, ...(files ? { stateDir: files.stateDir } : {}) })
          : ['report', repo, '--integration-mode', 'direct', '--as-of', at, '--out', outPath, '--no-state', '--wait-on-rate-limit'];
        const r = spawnSync(process.execPath, [cliPath, ...args], { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: stepTimeoutMs(args) });
        if (files) appendStepLog(files.logPath, r);
        if (r.error) return { exitCode: 1, stderrTail: `scan did not finish: ${r.error.message}` };
        return { exitCode: r.status ?? 1, stderrTail: (r.stderr ?? '').split('\n').slice(-5).join('\n') };
      },
      ...(scoring
        ? {
            runScore: (repo: string, at: string, dir: string, force: boolean): ScoreOutcome => {
              try {
                const { exitCode, state: scoredState } = runScoredReport(
                  { repo, outDir: dir, asOf: at, capUsd: capOf(repo), model: scoring.model, exclusion, exclusionArgs, lookbackDays, minAgeDays, maxPrs, report: false, force },
                  defaultScoredReportDeps({ env, pipelineDir: scoring.pipelineDir, ...(typeof values.python === 'string' ? { python: values.python } : {}), log: (line) => io.writeStderr(`  ${line}\n`) }),
                );
                const failed = Object.entries(scoredState.steps).find(([, step]) => step.status !== 'done');
                const base = { wallMs: scoredState.totals.wall_ms, costUsd: scoredState.totals.cost_usd };
                if (exitCode !== 0 || !scoredState.scoring || !scoredState.plan) return { ...base, status: exitCode === 2 ? 'partial' : 'failed', detail: failed ? `${failed[0]}: ${failed[1].detail ?? failed[1].status}` : 'scoring did not finish' };
                return { ...base, status: 'done', scored: { scores: scoredReportPaths(dir, repo).scores, scoresSha256: scoredState.scoring.scores_sha256, lookbackDays: scoredState.plan.lookback_days, minAgeDays: scoredState.plan.min_age_days ?? 0, repoVisibility: scoredState.plan.visibility } };
              } catch (error) {
                return { status: 'failed', wallMs: 0, costUsd: 0, detail: error instanceof ScoredReportRefusal ? `${error.code}: ${error.message}` : (error as Error).message };
              }
            },
          }
        : {}),
      rateLimit: () => {
        try {
          const raw = execFileSync('gh', ['api', 'rate_limit'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
          const r = (JSON.parse(raw) as { resources: Record<string, { remaining: number; reset: number }> }).resources;
          const tight = [r.core!, r.graphql!].sort((a, b) => a.remaining - b.remaining)[0]!;
          return { remaining: tight.remaining, resetAt: tight.reset * 1000 };
        } catch {
          return null;
        }
      },
      sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
      now: () => Date.now(),
      log: (line) => io.writeStderr(`${line}\n`),
    },
  );
  const rows = Object.values(state.repos).map((r) => {
    const t = (s?: { wall_ms?: number }) => (s?.wall_ms === undefined ? '–' : `${Math.round(s.wall_ms / 1000)}s`);
    const cost = r.steps.score?.cost_usd === undefined ? '' : ` $${r.steps.score.cost_usd.toFixed(2)}`;
    return `| ${r.repo} | ${r.steps.scan?.status ?? '–'} ${t(r.steps.scan)} | ${r.steps.rescan?.status ?? '–'} ${t(r.steps.rescan)} | ${r.steps.score?.status ?? '–'} ${t(r.steps.score)}${cost} | ${r.review ? (r.review.passed ? (r.review.borderline ? 'pass (borderline)' : 'pass') : `fail: ${r.review.failed.join(', ')}`) : '–'} |`;
  });
  io.writeStdout(['| repo | scan | rescan | score | review |', '|---|---|---|---|---|', ...rows].join('\n') + '\n');
  return { exitCode: 0 };
}


/** Check current GitHub visibility, independently of the report and site visibility. */
export function githubRepoVisibility(repo: string, env: NodeJS.ProcessEnv): 'public' | 'private' {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some((part) => part === '.' || part === '..'))
    throw new Error('expected a GitHub owner/name');
  const visibility = execFileSync('gh', ['api', `repos/${repo}`, '--jq', '.visibility'], {
    env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000,
  }).trim();
  if (visibility === 'public') return 'public';
  if (visibility === 'private' || visibility === 'internal') return 'private';
  throw new Error(`GitHub visibility could not be verified for ${repo}`);
}
