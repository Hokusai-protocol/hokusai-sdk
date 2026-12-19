/**
 * `hokusai-scan report-scored` (HOK-3552): one command from a repository to a
 * scored `arbiter_report/v2`. See `run.ts` and docs/arbiter/scored-report.md.
 *
 *   report-scored <owner/name> --out <dir outside git> --model <fine-tuned manifest .json | fitted 0.2.0 file> --pipeline-dir <hokusai-data-pipeline>
 *                 --cap-usd <dollars> (--exclude-corpus-manifest <path>... | --exclude-hashes <file>)
 *                 [--consent <json>] [--as-of <iso>] [--lookback-days 365] [--min-age-days 30] [--max-prs 2000]
 *                 [--python <bin>] [--force] [--no-report]
 *     Exit 0 when the report is written, 2 on bad input or a refusal,
 *     4 when scoring stopped at the cap (run again to resume), 3 when a step failed.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TrainingExclusion } from '../example-reports/select.js';
import {
  SCORED_REPORT_DEFAULTS,
  ScoredReportRefusal,
  isFineTunedModel,
  runScoredReport,
  scoredReportPaths,
  type CommandResult,
  type ScoredReportDeps,
} from './run.js';

export const SCORED_REPORT_COMMANDS = ['report-scored'] as const;
/** A hung clone, API call or batch must not stall an unattended run; above the 2-hour rate-limit wait. */
const STEP_TIMEOUT_MS = 6 * 60 * 60 * 1000;
/** The slowest real report scan took 22.5 s per PR, sharing GitHub's rate limit with another scan. */
const REPORT_SCAN_MS_PER_PR = 30_000;

/** Appends one run's whole stderr to a step's log, under a dated line with its exit code. */
export function appendStepLog(
  logPath: string,
  r: { status: number | null; stderr?: string | null; error?: Error },
): void {
  mkdirSync(dirname(logPath), { recursive: true });
  appendFileSync(
    logPath,
    `--- ${new Date().toISOString()} exit ${r.error ? 'none' : (r.status ?? 'none')}\n${r.stderr ?? ''}${r.error ? `did not finish: ${r.error.message}\n` : ''}`,
  );
}

/**
 * The time limit for one step. The report scan's work grows with the PRs in
 * its window, so its limit does too; a fixed limit killed two real scans that
 * were still making progress. A killed scan resumes from its progress file.
 */
export function stepTimeoutMs(args: readonly string[]): number {
  if (args[0] !== 'report') return STEP_TIMEOUT_MS;
  const maxPrs = Number(args[args.indexOf('--max-prs') + 1]);
  return args.includes('--max-prs') && Number.isInteger(maxPrs) && maxPrs > 0
    ? Math.max(STEP_TIMEOUT_MS, maxPrs * REPORT_SCAN_MS_PER_PR)
    : STEP_TIMEOUT_MS;
}

export interface ScoredCliIO {
  writeStdout(text: string): void;
  writeStderr(text: string): void;
  cwd: string;
  env: NodeJS.ProcessEnv;
}

const OPTIONS = {
  out: { type: 'string' },
  model: { type: 'string' },
  'pipeline-dir': { type: 'string' },
  python: { type: 'string' },
  'cap-usd': { type: 'string' },
  consent: { type: 'string' },
  'as-of': { type: 'string' },
  'lookback-days': { type: 'string' },
  'min-age-days': { type: 'string' },
  'max-prs': { type: 'string' },
  'exclude-corpus-manifest': { type: 'string', multiple: true },
  'exclude-hashes': { type: 'string' },
  force: { type: 'boolean' },
  'no-report': { type: 'boolean' },
} as const;

/** The exclusion lists as a membership check, and as arguments for the report scan's own check. */
export function loadExclusionLists(
  manifests: readonly string[],
  hashes: string | undefined,
): { exclusion: TrainingExclusion; args: string[]; issues: string[] } {
  const exclusion = new TrainingExclusion();
  const args: string[] = [];
  const issues: string[] = [];
  for (const path of manifests) {
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Parameters<
      TrainingExclusion['addCorpusManifest']
    >[0] & { issue?: unknown };
    exclusion.addCorpusManifest(manifest);
    if (typeof manifest.issue === 'string') issues.push(manifest.issue);
    args.push('--exclude-corpus-manifest', path);
  }
  if (hashes) {
    exclusion.addHashedList(
      JSON.parse(readFileSync(hashes, 'utf8')) as Parameters<
        TrainingExclusion['addHashedList']
      >[0],
    );
    args.push('--exclude-hashes', hashes);
  }
  return { exclusion, args, issues };
}

/**
 * The fine-tuned model trained on repos HOK-3612 chose from the HOK-3627 roster, and its
 * held-out repos came from there too. Only the roster covers both, so a fine-tuned report
 * needs it: the model's own list names training repos only.
 */
export const FINE_TUNED_EXCLUSION_ISSUE = 'HOK-3627';

const tail = (text: string | null | undefined) =>
  (text ?? '').split('\n').slice(-6).join('\n');

/** Production dependencies: `gh` for GitHub, this package's CLI for the scan steps, Python for the scorer. */
export function defaultScoredReportDeps(input: {
  env: NodeJS.ProcessEnv;
  pipelineDir: string;
  python?: string;
  log: (line: string) => void;
}): ScoredReportDeps {
  const cliPath = fileURLToPath(new URL('../cli.js', import.meta.url));
  const env = { ...input.env };
  if (!env.GITHUB_TOKEN) {
    try {
      env.GITHUB_TOKEN = execFileSync('gh', ['auth', 'token'], {
        encoding: 'utf8',
      }).trim();
    } catch {
      /* the steps report the missing token themselves */
    }
  }
  const venv = join(input.pipelineDir, 'venv', 'bin', 'python');
  const python = input.python ?? (existsSync(venv) ? venv : 'python3');
  const spawn = (
    command: string,
    args: readonly string[],
    cwd?: string,
    timeout: number = STEP_TIMEOUT_MS,
    logPath?: string,
  ): CommandResult => {
    // The state file keeps the tail of a failed step. The whole stderr goes to the step's log,
    // so a PR the scan skipped can be traced afterwards.
    const r = spawnSync(command, [...args], {
      env,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      timeout,
      ...(cwd ? { cwd } : {}),
    });
    if (logPath) appendStepLog(logPath, r);
    if (r.error)
      return { exitCode: 1, stderrTail: `did not finish: ${r.error.message}` };
    return { exitCode: r.status ?? 1, stderrTail: tail(r.stderr) };
  };
  const gh = (args: string[]) =>
    execFileSync('gh', args, {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  return {
    visibility: (repo) =>
      gh(['api', `repos/${repo}`, '--jq', '.private']) === 'true'
        ? 'private'
        : 'public',
    countMergedPrs: (repo, from, until) => {
      const range = `${from.toISOString().slice(0, 19)}Z..${until.toISOString().slice(0, 19)}Z`;
      return Number(
        gh([
          'api',
          'graphql',
          '-f',
          'query=query($q:String!){search(query:$q,type:ISSUE,first:1){issueCount}}',
          '-f',
          `q=repo:${repo} is:pr is:merged merged:${range}`,
          '--jq',
          '.data.search.issueCount',
        ]),
      );
    },
    runCli: (args, logPath) =>
      spawn(
        process.execPath,
        [cliPath, ...args],
        undefined,
        stepTimeoutMs(args),
        logPath,
      ),
    trainedOn: (repo, model) => {
      const r = spawnSync(
        python,
        [
          join(input.pipelineDir, 'scripts', 'arbiter', 'rework_risk.py'),
          'overlap',
          '--model',
          model,
          '--repo',
          repo,
        ],
        { env, encoding: 'utf8', cwd: input.pipelineDir, timeout: 120_000 },
      );
      if (r.status !== 0)
        throw new Error(
          r.error?.message ?? tail(r.stderr) ?? 'overlap check failed',
        );
      // It names only repositories the model never trained on, and counts the rest.
      const result = JSON.parse(r.stdout) as {
        repos: number;
        trained_on: number;
      };
      if (result.repos !== 1)
        throw new Error('overlap check answered for another repository');
      return result.trained_on > 0;
    },
    runScorer: (args, logPath) =>
      spawn(
        python,
        [
          join(input.pipelineDir, 'scripts', 'arbiter', 'rework_risk.py'),
          'score',
          ...args,
        ],
        input.pipelineDir,
        STEP_TIMEOUT_MS,
        logPath,
      ),
    insideGitWorkTree: (dir) =>
      spawnSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], {
        encoding: 'utf8',
      }).stdout?.trim() === 'true',
    now: () => Date.now(),
    log: input.log,
  };
}

export function runScoredReportCli(
  command: string,
  argv: readonly string[],
  io: ScoredCliIO,
): { exitCode: number } {
  const fail = (message: string) => {
    io.writeStderr(`error: ${message}\n`);
    return { exitCode: 2 };
  };
  if (!(SCORED_REPORT_COMMANDS as readonly string[]).includes(command))
    return fail(`unknown command ${command}`);
  let values: { [K in keyof typeof OPTIONS]?: string | boolean | string[] };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: [...argv],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    }));
  } catch (error) {
    return fail((error as Error).message);
  }
  const path = (key: keyof typeof OPTIONS) =>
    typeof values[key] === 'string' ? resolve(io.cwd, values[key]) : undefined;
  const repo = positionals[0];
  const outDir = path('out');
  const model = path('model');
  const pipelineDir = path('pipeline-dir');
  if (
    positionals.length !== 1 ||
    !repo ||
    !outDir ||
    !model ||
    !pipelineDir ||
    typeof values['cap-usd'] !== 'string'
  )
    return fail(
      'report-scored needs <owner/name>, --out <dir>, --model <file>, --pipeline-dir <dir> and --cap-usd <dollars>',
    );
  if (!existsSync(model))
    return fail(
      "--model must point to the fine-tuned model's manifest or a fitted 0.2.0 file",
    );
  if (!existsSync(join(pipelineDir, 'scripts', 'arbiter', 'rework_risk.py')))
    return fail(
      '--pipeline-dir must be a hokusai-data-pipeline checkout with scripts/arbiter/rework_risk.py',
    );
  const whole = (key: 'lookback-days' | 'max-prs' | 'min-age-days') =>
    values[key] === undefined ? undefined : Number(values[key]);
  let lists: ReturnType<typeof loadExclusionLists>;
  try {
    lists = loadExclusionLists(
      ((values['exclude-corpus-manifest'] as string[] | undefined) ?? []).map(
        (p) => resolve(io.cwd, p),
      ),
      path('exclude-hashes'),
    );
  } catch (error) {
    return fail(`unreadable exclusion list: ${(error as Error).message}`);
  }
  if (
    isFineTunedModel(model) &&
    !lists.issues.includes(FINE_TUNED_EXCLUSION_ISSUE)
  )
    return fail(
      'membership_unverifiable: the fine-tuned model needs --exclude-corpus-manifest fixtures/arbiter/corpus/hok-3627-candidate-roster.json, which holds every repo it trained on or is held out for',
    );
  const consent = path('consent');
  const lookbackDays = whole('lookback-days');
  const maxPrs = whole('max-prs');
  // A backtest needs outcomes: by default the window ends one horizon before the clock.
  const minAgeDays = whole('min-age-days') ?? SCORED_REPORT_DEFAULTS.minAgeDays;
  try {
    const { exitCode, state } = runScoredReport(
      {
        repo,
        outDir,
        model,
        capUsd: Number(values['cap-usd']),
        asOf:
          typeof values['as-of'] === 'string'
            ? values['as-of']
            : new Date().toISOString(),
        exclusion: lists.exclusion,
        exclusionArgs: lists.args,
        ...(lookbackDays !== undefined ? { lookbackDays } : {}),
        ...(maxPrs !== undefined ? { maxPrs } : {}),
        minAgeDays,
        ...(consent ? { consent } : {}),
        force: values.force === true,
        report: values['no-report'] !== true,
      },
      defaultScoredReportDeps({
        env: io.env,
        pipelineDir,
        ...(typeof values.python === 'string' ? { python: values.python } : {}),
        log: (line) => io.writeStderr(`${line}\n`),
      }),
    );
    const failed = Object.entries(state.steps).find(
      ([, step]) => step.status === 'failed',
    );
    if (failed)
      io.writeStderr(
        `error: step ${failed[0]} failed${failed[1].detail ? `:\n${failed[1].detail}` : ''}\nfull output: ${join(scoredReportPaths(outDir, repo).logs, `${failed[0]}.log`)}\n`,
      );
    io.writeStdout(
      `${JSON.stringify({ repo: state.repo, as_of: state.as_of, lookback_days: state.plan?.lookback_days ?? null, min_age_days: state.plan?.min_age_days ?? 0, steps: Object.fromEntries(Object.entries(state.steps).map(([name, step]) => [name, step.status])), scoring: state.scoring, totals: state.totals, report: exitCode === 0 && values['no-report'] !== true ? scoredReportPaths(outDir, repo).report : null })}\n`,
    );
    return { exitCode: exitCode === 0 ? 0 : exitCode === 2 ? 4 : 3 };
  } catch (error) {
    if (error instanceof ScoredReportRefusal)
      return fail(`${error.code}: ${error.message}`);
    return fail((error as Error).message);
  }
}
