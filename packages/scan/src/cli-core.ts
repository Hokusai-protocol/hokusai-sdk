/**
 * `hokusai-scan` command implementation, shared verbatim by the bin entry
 * (`cli.ts`) and the GitHub Action entry (`action-entry.ts`) so the two can
 * never drift.
 *
 * Contract:
 * - stdout carries data only (JSONL labels, candidate-feature JSON, or the
 *   combined scan object).
 * - stderr carries diagnostics only, every line prefixed `info:`, `warn:`,
 *   or `error:`.
 * - Exit codes: 0 success; 1 unexpected internal error; 2 invalid input;
 *   3 upstream (GitHub) failure.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { CORRECTIVE_REWORK_DEFINITIONS, type ArbiterSurvivalLabelV1, type HorizonDays, type IntegrationMode } from '@hokusai/core';
import { extractCandidateFeatures } from './candidate-features.js';
import { SCAN_CONTRACT, scanContractVersion } from './contract.js';
import {
  ScanUpstreamError,
  createDefaultDeps,
  createOfflineGitHubClient,
  createDefaultScanGitHubClient,
  type RateLimitWait,
} from './default-deps.js';
import {
  ScanInputError,
  validateAsOf,
  validateGithubRepo,
  validateHorizons,
  validateIntegrationBranch,
  validateIntegrationMode,
  validateMaxPrs,
  validatePrNumber,
  validatePrUrl,
  validateRepoDir,
  validateTokenEnvName,
  type GithubRepoRef,
} from './inputs.js';
import {
  serializeCandidateFeatures,
  serializeSurvivalLabels,
  sortMergedPrsForEmission,
} from './serialize.js';
import { execArgvCommand } from './shell-utils.js';
import {
  enumerateMergedPrs,
  isSkippedPr,
  labelMergedPr,
  resolveMergedPr,
  summarizeLabels,
  type MergedPrRef,
  type SurvivalLabellerDeps,
  type SurvivalLabellerTarget,
} from './survival-labeller.js';
import { runShadowCli } from './shadow/cli.js';
import { runCorpusCli } from './corpus/cli.js';
import { SCAN_VERSION } from './version.js';
import { runExampleCli } from './example-reports/cli.js';
import { runExamplePublishCli } from './example-reports/publish.js';
import { runScoredReportCli } from './scored-report/cli.js';
import { createOfflineScanGitHubClient } from './orchestrate/github.js';
import { collectOutcomes, type OutcomePr } from './orchestrate/outcomes.js';
import { IntegrationBranchError, resolveIntegrationBranch } from './orchestrate/integration-branch.js';
import { runReportScan, RetrospectiveUnavailableError, type RetrospectivePin, type RetrospectiveScanResult, type RetrospectiveScoresPin } from './orchestrate/scan-report.js';
import { TrainingExclusion } from './example-reports/select.js';
import { AttributionConfigError, resolveAttributionConfig } from './attribution/engine.js';
import { emitReport, emitReportV2 } from './report/build.js';
import { buildContributionPayload, submitReport } from './report/contribute.js';
import type { FetchTransport } from '@hokusai/core';

export const EXIT_OK = 0;
export const EXIT_INTERNAL = 1;
export const EXIT_INVALID_INPUT = 2;
export const EXIT_UPSTREAM = 3;

/** Ambient world handed to the command, injectable for tests. */
export interface CliIo {
  writeStdout: (text: string) => void;
  writeStderr: (text: string) => void;
  env: Record<string, string | undefined>;
}

export interface CliRunResult {
  exitCode: number;
  /** Label rows written (0 on empty output; 1 per extract blob). */
  rowCount: number;
  /** Absolute output file path, or null when writing to stdout. */
  outputPath: string | null;
  /** Human-readable status lines for the Action job summary. */
  summaryLines: string[];
}

const USAGE = `usage: hokusai-scan <label|extract|scan|report|outcomes> [options]

label    --repo <path> --integration-branch <name> [--integration-mode promotion|direct]
         [--github-repo <owner/name>]
         [--pr-url <url>] [--horizons 14,30,60] [--max-prs <n>] [--as-of <iso>]
         [--no-links] [--offline] [--token-env <NAME>] [--out <path|->] [--debug]
extract  --repo <path> --pr <n> [--base-ref <ref>] [--config-path <path>]
         [--offline] [--token-env <NAME>] [--out <path|->] [--debug]
scan     --repo <path> --integration-branch <name> --pr <n> [common options]
report   [<github-url|owner/name>] [--repo <path>] [--integration-branch <name>]
         [--integration-mode promotion|direct]
         [--lookback-days <n>] [--min-age-days <n>] [--max-prs <n>] [--horizons 14,30,60]
         [--state-dir <path>] [--contribute [--dry-run]] [--wait-on-rate-limit]
         [--report-v2 [--retrospective-artifact <path> --retrospective-split-manifest <path>
                       --retrospective-artifact-sha256 <hex> --retrospective-target <cr-x.y.z>
                       --retrospective-horizon 14|30|60]]
                     | --report-v2 --retrospective-scores <path> --retrospective-scores-sha256 <hex>
                       --retrospective-target <cr-x.y.z> --retrospective-horizon 14|30|60
                       (--exclude-corpus-manifest <path>... | --exclude-hashes <file>)]
         (--report-v2 emits the proposed arbiter_report/v2 instead of v1; off by default.
          The --retrospective-* options pin a head artifact and must be given together.
          See docs/arbiter/retrospective-scan.md)
outcomes --repo <path> --github-repo <owner/name> --branch <name> --prs <json>
         --definition <cr-x.y.z> [--horizon 14|30|60] [--as-of <iso>]
         [--token-env <NAME>] [--wait-on-rate-limit] [--out <path|->]
         (for merged PRs you name, was each reverted or repaired within the horizon?
          --prs holds [{"pr_number": 1, "merge_sha": "<sha>"}]; one JSON line per PR; HOK-3720)

shadow-score     --data-dir <path> --integration-branch <name> [--repo <path>]
                 [--github-repo <owner/name>] [--threshold 0.5]
                 [--bootstrap-days 30] [--max-prs 200]
shadow-backfill  --data-dir <path> --integration-branch <name> [--repo <path>]
                 [--github-repo <owner/name>] [--horizon-days 30]
shadow-report    --data-dir <path> [--window-days 30] [--horizon-days 30]
                 (shadow commands always exit 0 and print SHADOW_* lines)

corpus-enumerate --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>]
                 (HOK-3022 corpus; prs.jsonl in the cache holds raw titles/bodies and stays local)
corpus-backfill  --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>]
corpus-label     --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>] [--as-of <iso>]
                 [--archive-cache-dir <path>] [--out <run-manifest.json>]
                 (S2 v1.1.0 rows per enumerated PR × 14/30/60 into <cache>/<repo>/s2.jsonl.gz)
corpus-corrective --manifest <cohort.json> --cache-dir <path> [--repo <owner/name>] [--as-of <iso>]
                 [--archive-cache-dir <path>] [--out <run-manifest.json>]
                 (corrective-rework candidates, repair pairs and rows per labelled repo; HOK-3267)
corpus-corrective-derive --manifest <cohort.json> --cache-dir <path> --definition <cr-x.y.z> [--repo <owner/name>]
                 (corrective rows under another definition, from existing repair pairs; HOK-3269)
corpus-report    --manifest <cohort.json> --cache-dir <path> --as-of <iso> --out <dir> [--notes <flag-notes.json>]
                 (per repo × horizon sanity report, flags and run manifest from persisted outputs; HOK-3268)
corpus-repo-report --cache-dir <path> --repo <owner/name> [--repo ...] --merged-from <date> --merged-until <date> --as-of <iso> --out <dir> [--reuse-features <dir>]
                 (descriptive arbiter_report/v2 per repo from a finished corpus run; no GitHub or model calls; HOK-3656)
corpus-calibration-sample --manifest <cohort.json> --cache-dir <path> --plan <plan.json> --exclude-slice <slice.json> [--exclude-sample <sample.json> ...] --out <private dir>
                 (stratified calibration sample, evaluation slice excluded; HOK-3269)
corpus-calibration-evidence --manifest <cohort.json> --cache-dir <path> --sample <private dir>
                 (per-item diffs, candidate fixes and related later PRs, plus the blank human-audit sheet; HOK-3269)
corpus-calibration-score --sample <private dir>
                 (precision, recall, kappa and cause distribution from the model and human-audit sheets; HOK-3269)
corpus-calibration-gold --sample <private dir> --gold <gold.json>
                 (mix hidden known-answer rows into the blank human-audit sheet; HOK-3269)
corpus-calibration-screen --gold <gold.json> (--out <blank sheet> | --sheet <filled sheet>)
                 (write or grade the auditor screening test; HOK-3269)
corpus-calibration-topup --sample <private dir> --plan <plan.json> --gold <gold.json>
                 (audit top-up under a later plan: re-derive audit flags, write the blank top-up sheet with new hidden rows; HOK-3269)
corpus-features  --manifest <cohort.json> --cache-dir <path> --step ci|evidence|timeline|extract|manifest [--repo <owner/name>] [--out <file>] [--ci-capture-from <iso>]
                 (merge-time feature rows per enumerated PR; raw evidence stays local; HOK-3023)
corpus-feature-replay --manifest <cohort.json> --cache-dir <path> --exclude-slice <slice.json> --out <private dir> [--seed <hex>]
                 (leakage replay on sampled development-repo PRs; stdout holds pooled counts only; HOK-3023)
corpus-feature-audit --columns <columns.json> [--allow-segments] | --print-manifest
                 (HOK-3023 leakage validator; exit 1 means leakage, 2 means bad input)

example-review   --report <json> --repo <owner/name> --manifest <example manifest> [--rescan <json>] [--page <html>] [--out <json>]
                 (automated honesty checks on one example report; exit 1 means it cannot be published; HOK-3515)
report-scored    <owner/name> --out <dir outside git> --model <fitted model> --pipeline-dir <hokusai-data-pipeline>
                 --cap-usd <dollars> (--exclude-corpus-manifest <path>... | --exclude-hashes <file>)
                 [--consent <json>] [--as-of <iso>] [--lookback-days 365] [--min-age-days 30] [--max-prs 2000] [--python <bin>] [--force] [--no-report]
                 (collects a repository outside the corpus, scores it with rework-risk/0.2.0 and writes arbiter_report/v2;
                  see docs/arbiter/scored-report.md)
example-publish  --manifest <example manifest> --opt-outs <json> [--out <batch dir> | --withdraw-only] [--approvals <json>] [--site <origin>] [--apply | --refresh-plan | --capture-previews]
example-batch    --manifest <example manifest> --probe <probe.json> --batch <name> --out <dir> [--as-of <iso>] [--roles primary,swap] [--repo <owner/name>] [--force] [--no-rescan]
                 [--model <fitted model> --pipeline-dir <hokusai-data-pipeline> --cap-usd <dollars per repo> [--cap-usd-for <owner/name>=<dollars>]...
                  [--lookback-days 365] [--min-age-days 30] [--max-prs 2000] [--python <bin>]]
                 (scan, re-scan and review every eligible repo of a batch; resumable; HOK-3515)
`;

const OPTION_SPEC = {
  'repo': { type: 'string' },
  'integration-branch': { type: 'string' },
  'integration-mode': { type: 'string' },
  'github-repo': { type: 'string' },
  'pr': { type: 'string' },
  'pr-url': { type: 'string' },
  'base-ref': { type: 'string' },
  'config-path': { type: 'string' },
  'horizons': { type: 'string' },
  'max-prs': { type: 'string' },
  'as-of': { type: 'string' },
  'token-env': { type: 'string' },
  'out': { type: 'string' },
  'no-links': { type: 'boolean' },
  'offline': { type: 'boolean' },
  'debug': { type: 'boolean' },
  'lookback-days': { type: 'string' },
  'max-lookback-days': { type: 'string' },
  'min-age-days': { type: 'string' },
  'static-analysis': { type: 'string' },
  'state-dir': { type: 'string' },
  'no-state': { type: 'boolean' },
  'wait-on-rate-limit': { type: 'boolean' },
  'report-v2': { type: 'boolean' },
  'retrospective-artifact': { type: 'string' },
  'retrospective-split-manifest': { type: 'string' },
  'retrospective-artifact-sha256': { type: 'string' },
  'retrospective-target': { type: 'string' },
  'retrospective-horizon': { type: 'string' },
  'retrospective-scores': { type: 'string' },
  'retrospective-scores-sha256': { type: 'string' },
  'exclude-corpus-manifest': { type: 'string', multiple: true },
  'exclude-hashes': { type: 'string' },
  'attribution-config': { type: 'string' },
  'branch': { type: 'string' },
  'prs': { type: 'string' },
  'definition': { type: 'string' },
  'horizon': { type: 'string' },
  'contribute': { type: 'boolean' },
  'dry-run': { type: 'boolean' },
  'api-key-env': { type: 'string' },
  'help': { type: 'boolean' },
} as const;

interface CommandContext {
  io: CliIo;
  debug: boolean;
  token: string | undefined;
  summaryLines: string[];
}

function makeDiagnostics(context: CommandContext) {
  const redact = (text: string): string =>
    context.token ? text.split(context.token).join('***') : text;
  return {
    info: (message: string) => context.io.writeStderr(`info: ${redact(message)}\n`),
    warn: (message: string) => context.io.writeStderr(`warn: ${redact(message)}\n`),
    error: (message: string) => context.io.writeStderr(`error: ${redact(message)}\n`),
  };
}

export function runScanCli(argv: readonly string[], io: CliIo): CliRunResult {
  const context: CommandContext = { io, debug: false, token: undefined, summaryLines: [] };
  const diag = makeDiagnostics(context);
  try {
    const [command, ...rest] = argv;
    if (command === undefined || command === '--help' || command === 'help') {
      io.writeStderr(USAGE);
      return { exitCode: command === undefined ? EXIT_INVALID_INPUT : EXIT_OK, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command.startsWith('shadow-')) {
      // Shadow mode is fail-silent (HOK-2820): the sub-CLI always exits 0
      // and writes only SHADOW_* lines to stdout. Never gates anything.
      const result = runShadowCli(command, rest, {
        log: (line) => io.writeStdout(`${line}\n`),
        cwd: process.cwd(),
      });
      return { exitCode: result.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command === 'report-scored') {
      const result = runScoredReportCli(command, rest, { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd(), env: io.env });
      return { exitCode: result.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command.startsWith('example-')) {
      const result = runExampleCli(command, rest, { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd(), env: io.env });
      return { exitCode: result.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command.startsWith('corpus-')) {
      // corpus-repo-report reads blobless clones offline: never fetch a missing object.
      if (command === 'corpus-repo-report') process.env.GIT_NO_LAZY_FETCH = '1';
      const result = runCorpusCli(command, rest, { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd() });
      return { exitCode: result.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (command !== 'label' && command !== 'extract' && command !== 'scan' && command !== 'outcomes') {
      throw new ScanInputError(`unknown subcommand ${command}; expected label, extract, scan, or outcomes`);
    }

    let values: Record<string, string | boolean | string[] | undefined>;
    try {
      ({ values } = parseArgs({ args: [...rest], options: OPTION_SPEC, strict: true, allowPositionals: false }));
    } catch (error) {
      throw new ScanInputError((error as Error).message);
    }
    if (values.help === true) {
      io.writeStderr(USAGE);
      return { exitCode: EXIT_OK, rowCount: 0, outputPath: null, summaryLines: [] };
    }

    context.debug = values.debug === true;
    const tokenEnvName = validateTokenEnvName(values['token-env'] as string | undefined);
    context.token = io.env[tokenEnvName];

    const repoDir = resolveRepoDir(values.repo as string | undefined);
    const offline = values.offline === true;
    const asOf = validateAsOf(values['as-of'] as string | undefined);
    const outSpec = (values.out as string | undefined) ?? '-';

    let output: string;
    let rowCount: number;

    if (command === 'outcomes') {
      ({ output, rowCount } = runOutcomes(context, values, repoDir, asOf ?? new Date()));
    } else if (command === 'label') {
      ({ output, rowCount } = runLabel(context, {
        repoDir,
        offline,
        asOf,
        integrationBranch: validateIntegrationBranch(values['integration-branch'] as string | undefined, validateIntegrationMode(values['integration-mode'] as string | undefined)),
        integrationMode: validateIntegrationMode(values['integration-mode'] as string | undefined),
        githubRepo: validateGithubRepo(values['github-repo'] as string | undefined),
        prUrl: validatePrUrl(values['pr-url'] as string | undefined),
        horizons: validateHorizons(values.horizons as string | undefined),
        maxPrs: validateMaxPrs(values['max-prs'] as string | undefined),
        includeLinkedReferences: values['no-links'] === true || offline ? false : undefined,
      }));
    } else if (command === 'extract') {
      ({ output, rowCount } = runExtract(context, {
        repoDir,
        offline,
        prNumber: validatePrNumber(values.pr as string | undefined),
        baseRef: values['base-ref'] as string | undefined,
        configPath: values['config-path'] as string | undefined,
      }));
    } else {
      ({ output, rowCount } = runCombinedScan(context, {
        repoDir,
        offline,
        asOf,
        integrationBranch: validateIntegrationBranch(values['integration-branch'] as string | undefined, validateIntegrationMode(values['integration-mode'] as string | undefined)),
        integrationMode: validateIntegrationMode(values['integration-mode'] as string | undefined),
        githubRepo: validateGithubRepo(values['github-repo'] as string | undefined),
        prNumber: validatePrNumber(values.pr as string | undefined),
        baseRef: values['base-ref'] as string | undefined,
        configPath: values['config-path'] as string | undefined,
        horizons: validateHorizons(values.horizons as string | undefined),
        maxPrs: validateMaxPrs(values['max-prs'] as string | undefined),
        includeLinkedReferences: values['no-links'] === true || offline ? false : undefined,
      }));
    }

    let outputPath: string | null = null;
    if (outSpec === '-') {
      io.writeStdout(output);
    } else {
      outputPath = resolve(outSpec);
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, output);
    }
    context.summaryLines.unshift(`contract ${scanContractVersion()}`, `rows ${rowCount}`);
    return { exitCode: EXIT_OK, rowCount, outputPath, summaryLines: context.summaryLines };
  } catch (error) {
    if (error instanceof ScanInputError) {
      diag.error(error.message);
      return { exitCode: EXIT_INVALID_INPUT, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    if (error instanceof ScanUpstreamError) {
      diag.error(error.message);
      return { exitCode: EXIT_UPSTREAM, rowCount: 0, outputPath: null, summaryLines: [] };
    }
    diag.error(`unexpected: ${(error as Error).message}`);
    if (context.debug && (error as Error).stack) {
      for (const line of ((error as Error).stack as string).split('\n')) {
        diag.error(line);
      }
    }
    return { exitCode: EXIT_INTERNAL, rowCount: 0, outputPath: null, summaryLines: [] };
  }
}

const RETROSPECTIVE_PIN_OPTIONS = ['retrospective-artifact', 'retrospective-split-manifest', 'retrospective-artifact-sha256', 'retrospective-target', 'retrospective-horizon'] as const;
const RETROSPECTIVE_SCORES_OPTIONS = ['retrospective-scores', 'retrospective-scores-sha256', 'retrospective-target', 'retrospective-horizon'] as const;

/**
 * The pinned artifact or scores file, or null when none is named. Each set of
 * options is all-or-none, the two sets exclude each other, and both need
 * --report-v2.
 */
function parseRetrospectivePin(values: Record<string, string | boolean | string[] | undefined>, reportV2: boolean): RetrospectivePin | RetrospectiveScoresPin | null {
  const scores = values['retrospective-scores'] !== undefined || values['retrospective-scores-sha256'] !== undefined;
  const names: readonly string[] = scores ? RETROSPECTIVE_SCORES_OPTIONS : RETROSPECTIVE_PIN_OPTIONS;
  const all = [...new Set([...RETROSPECTIVE_PIN_OPTIONS, ...RETROSPECTIVE_SCORES_OPTIONS, 'exclude-corpus-manifest', 'exclude-hashes'])];
  const given = all.filter((name) => values[name] !== undefined);
  if (!given.length) return null;
  if (!reportV2) throw new ScanInputError('the --retrospective-* options require --report-v2');
  if (scores && (values['retrospective-artifact'] !== undefined || values['retrospective-split-manifest'] !== undefined || values['retrospective-artifact-sha256'] !== undefined))
    throw new ScanInputError('pin either an artifact (--retrospective-artifact) or a scores file (--retrospective-scores), not both');
  if (names.some((name) => values[name] === undefined)) throw new ScanInputError(`pinning ${scores ? 'a scores file' : 'an artifact'} needs all of: ${names.map((name) => `--${name}`).join(', ')}`);
  if (!scores && (values['exclude-corpus-manifest'] !== undefined || values['exclude-hashes'] !== undefined)) throw new ScanInputError('--exclude-corpus-manifest and --exclude-hashes apply only to --retrospective-scores');
  const shaName = scores ? 'retrospective-scores-sha256' : 'retrospective-artifact-sha256';
  const sha = values[shaName] as string;
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new ScanInputError(`--${shaName} must be 64 lowercase hex characters`);
  const horizon = Number(values['retrospective-horizon']);
  if (![14, 30, 60].includes(horizon)) throw new ScanInputError('--retrospective-horizon must be 14, 30 or 60');
  const read = (name: string, path = values[name] as string): Uint8Array => {
    try { return new Uint8Array(readFileSync(resolve(path))); }
    catch { throw new ScanInputError(`--${name} must point to a readable file`); }
  };
  const target = values['retrospective-target'] as string;
  if (!scores) return { artifact: read('retrospective-artifact'), splitManifest: read('retrospective-split-manifest'), artifact_sha256: sha, target, horizon_days: horizon };
  // Membership: every corpus manifest lists repos the model trained on or is held out for.
  const membership = new TrainingExclusion();
  const json = (name: string, path: string): unknown => {
    try { return JSON.parse(Buffer.from(read(name, path)).toString('utf8')); }
    catch (error) { if (error instanceof ScanInputError) throw error; throw new ScanInputError(`--${name} must point to valid JSON`); }
  };
  try {
    for (const path of (values['exclude-corpus-manifest'] as string[] | undefined) ?? []) membership.addCorpusManifest(json('exclude-corpus-manifest', path) as Parameters<TrainingExclusion['addCorpusManifest']>[0]);
    if (values['exclude-hashes'] !== undefined) membership.addHashedList(json('exclude-hashes', values['exclude-hashes'] as string) as Parameters<TrainingExclusion['addHashedList']>[0]);
  } catch (error) { if (error instanceof ScanInputError) throw error; throw new ScanInputError(`unreadable exclusion list: ${(error as Error).message}`); }
  if (membership.size === 0) throw new ScanInputError('--retrospective-scores needs --exclude-corpus-manifest or --exclude-hashes: without them the scan cannot show the repo is outside the training data');
  return { scores: read('retrospective-scores'), scores_sha256: sha, target, horizon_days: horizon, membership };
}

/** Async entry point for report scans; existing commands keep their synchronous API. */
export async function runScanCliAsync(argv: readonly string[], io: CliIo): Promise<CliRunResult> {
  if (argv[0] === 'example-publish') {
    const result = await runExamplePublishCli(argv.slice(1), { writeStdout: io.writeStdout, writeStderr: io.writeStderr, cwd: process.cwd(), env: io.env });
    return { exitCode: result.exitCode, rowCount: 0, outputPath: null, summaryLines: [] };
  }
  if (argv[0] !== 'report') return runScanCli(argv, io);
  return runReportCli(argv.slice(1), io);
}

async function runReportCli(argv: readonly string[], io: CliIo): Promise<CliRunResult> {
  const context: CommandContext = { io, debug: false, token: undefined, summaryLines: [] };
  const diag = makeDiagnostics(context);
  let temporaryRepo: string | null = null;
  try {
    let parsed;
    try { parsed = parseArgs({ args: [...argv], options: OPTION_SPEC, strict: true, allowPositionals: true }); }
    catch (error) { throw new ScanInputError((error as Error).message); }
    const values = parsed.values as Record<string, string | boolean | undefined>;
    if (values.help === true) { io.writeStderr(USAGE); return { exitCode: EXIT_OK, rowCount: 0, outputPath: null, summaryLines: [] }; }
    if (parsed.positionals.length > 1) throw new ScanInputError('report accepts at most one repository URL or owner/name positional');
    const tokenName = validateTokenEnvName(values['token-env'] as string | undefined);
    context.token = io.env[tokenName];
    const explicitRepo = validateGithubRepo(values['github-repo'] as string | undefined);
    const targetFromPositional = parseGithubTarget(parsed.positionals[0]);
    if (explicitRepo && targetFromPositional && (explicitRepo.owner !== targetFromPositional.owner || explicitRepo.repo !== targetFromPositional.repo)) {
      throw new ScanInputError('positional repository and --github-repo must match');
    }
    const github = explicitRepo ?? targetFromPositional;
    const offline = values.offline === true;
    let repoDir: string;
    if (values.repo) repoDir = resolveRepoDir(values.repo as string);
    else if (!offline && targetFromPositional?.url) {
      temporaryRepo = mkdtempSync(join(tmpdir(), 'hokusai-report-'));
      const result = execArgvCommand('git', ['clone', '--no-tags', targetFromPositional.url, temporaryRepo], { env: context.token ? { ...process.env, GH_TOKEN: context.token } : process.env });
      if (result.exitCode !== 0) throw new ScanUpstreamError('Unable to clone the public repository');
      repoDir = temporaryRepo;
    } else {
      throw new ScanInputError('report requires --repo <local checkout> or a public GitHub URL');
    }
    const resolvedGithub = requireGithubRepo(context, repoDir, github ?? undefined);
    const asOf = validateAsOf(values['as-of'] as string | undefined) ?? new Date();
    // --wait-on-rate-limit: long unattended scans (the example batch) wait out GitHub limits, up to 2 hours per client.
    const rateLimitWait: RateLimitWait | undefined = values['wait-on-rate-limit'] === true
      ? { maxWaitMs: 2 * 60 * 60 * 1000, onWait: (ms) => makeDiagnostics(context).warn(`GitHub rate limit reached; waiting ${Math.ceil(ms / 1000)}s`) }
      : undefined;
    const scanGithub = offline ? createOfflineScanGitHubClient() : createDefaultScanGitHubClient({ ...resolvedGithub, repoDir, ...(context.token ? { token: context.token } : {}) }, { rateLimitWait });
    const reportDeps = buildLabellerWorld(context, { repoDir, offline, asOf, integrationBranch: 'develop', githubRepo: resolvedGithub, rateLimitWait });
    if (offline) reportDeps.deps.github = createOfflineGitHubClient();
    const repoMetadata = offline ? { defaultBranch: (values['integration-branch'] as string | undefined) ?? '', private: false } : await scanGithub.getRepo();
    const explicitBranch = values['integration-branch'] as string | undefined;
    const explicitMode = values['integration-mode'] === undefined ? undefined : validateIntegrationMode(values['integration-mode'] as string);
    let integrationBranch: string;
    let integrationMode: IntegrationMode;
    if (explicitBranch) {
      integrationMode = explicitMode ?? 'promotion';
      integrationBranch = validateIntegrationBranch(explicitBranch, integrationMode);
    } else {
      const log = reportDeps.deps.runGit(['log', '--first-parent', '-200', '--pretty=format:%s', repoMetadata.defaultBranch]);
      if (log.exitCode !== 0) throw new ScanInputError('cannot read the repository default branch history');
      const resolved = resolveIntegrationBranch({
        defaultBranch: repoMetadata.defaultBranch, recentFirstParentSubjects: log.stdout.split('\n'), explicitMode: explicitMode ?? null,
        headRefLookup: (number) => { const result = execArgvCommand('gh', ['pr', 'view', String(number), '--json', 'headRefName'], { cwd: repoDir, ...(context.token ? { env: { ...process.env, GH_TOKEN: context.token } } : {}) }); if (result.exitCode !== 0) return null; try { return (JSON.parse(result.stdout) as { headRefName?: string }).headRefName ?? null; } catch { return null; } },
        remoteBranchExists: (ref) => execArgvCommand('git', ['-C', repoDir, 'ls-remote', '--exit-code', '--heads', 'origin', ref]).exitCode === 0,
      });
      integrationBranch = resolved.branch;
      integrationMode = resolved.mode;
    }
    if (temporaryRepo) {
      const fetched = execArgvCommand('git', ['-C', repoDir, 'fetch', '--no-tags', 'origin', integrationBranch], { env: context.token ? { ...process.env, GH_TOKEN: context.token } : process.env });
      if (fetched.exitCode !== 0) throw new ScanUpstreamError('Unable to fetch the integration branch');
      const checkout = execArgvCommand('git', ['-C', repoDir, 'checkout', '-B', integrationBranch, 'FETCH_HEAD']);
      if (checkout.exitCode !== 0) throw new ScanInputError('unable to check out the integration branch');
    }
    const lookback = parsePositiveInteger(values['lookback-days'] as string | undefined, 180, '--lookback-days', 3650);
    const maxLookback = parsePositiveInteger(values['max-lookback-days'] as string | undefined, 730, '--max-lookback-days', 3650);
    const minAgeText = values['min-age-days'] as string | undefined;
    const minAgeDays = minAgeText === undefined ? 0 : Number(minAgeText);
    if (!Number.isInteger(minAgeDays) || minAgeDays < 0 || minAgeDays >= lookback) throw new ScanInputError('--min-age-days must be a whole number of days, shorter than the lookback');
    const maxPrs = parsePositiveInteger(values['max-prs'] as string | undefined, 500, '--max-prs', 20000);
    const horizons = validateHorizons(values.horizons as string | undefined);
    const staticAnalysis = values['static-analysis'] === undefined ? 'off' : values['static-analysis'];
    if (staticAnalysis !== 'off' && staticAnalysis !== 'committed') throw new ScanInputError('--static-analysis must be off or committed');
    let attributionConfig = {};
    const configPath = values['attribution-config'] as string | undefined;
    if (configPath) { try { attributionConfig = JSON.parse(readFileSync(resolve(configPath), 'utf8')) as object; } catch { throw new ScanInputError('--attribution-config must point to valid JSON'); } }
    try { resolveAttributionConfig(attributionConfig); }
    catch (error) { if (error instanceof AttributionConfigError) throw new ScanInputError(error.message); throw error; }
    const stateDir = (values['state-dir'] as string | undefined) ?? (values['no-state'] === true ? undefined : join(repoDir, '.git', 'hokusai-scan', `${resolvedGithub.owner}__${resolvedGithub.repo}`));
    const reportV2 = values['report-v2'] === true;
    const pin = parseRetrospectivePin(values, reportV2);
    if (reportV2 && values.contribute === true) throw new ScanInputError('--contribute sends arbiter_report/v1 and cannot be combined with --report-v2');
    let retrospective: RetrospectiveScanResult | undefined;
    let saveState: (() => void) | undefined;
    const draft = await runReportScan({ ...resolvedGithub, repoDir, integrationBranch, integrationMode }, {
      runGit: reportDeps.deps.runGit, labeller: reportDeps.deps, github: scanGithub, now: () => asOf,
      onDiagnostic: (line) => io.writeStderr(`${line.startsWith('info:') || line.startsWith('warn:') || line.startsWith('error:') ? '' : 'info: '}${line}\n`),
    }, { lookbackDays: lookback, maxLookbackDays: maxLookback, minAgeDays, maxPrs, horizons, attributionConfig, staticAnalysis, scannerVersion: SCAN_VERSION, onStateSave: (save) => { saveState = save; }, ...(stateDir ? { stateDir } : {}), ...(reportV2 ? { retrospective: { pin, onResult: (result: RetrospectiveScanResult) => { retrospective = result; } } } : {}) });
    const output = reportV2 && retrospective ? emitReportV2(draft, retrospective) : emitReport(draft);
    const outSpec = (values.out as string | undefined) ?? '-';
    const outputPath = outSpec === '-' ? null : resolve(outSpec);
    if (values.contribute === true) {
      const built = buildContributionPayload(JSON.parse(output));
      if (values['dry-run'] === true) { if (outSpec === '-') io.writeStdout(built.body); else { mkdirSync(dirname(outputPath!), { recursive: true }); writeFileSync(outputPath!, built.body); } }
      else {
        const apiKeyName = validateTokenEnvName(values['api-key-env'] as string | undefined ?? 'HOKUSAI_API_KEY');
        const apiKey = io.env[apiKeyName];
        if (!apiKey) throw new ScanInputError(`missing API key in environment variable ${apiKeyName}`);
        const transport: FetchTransport = (input, init) => fetch(input, init);
        await submitReport(transport, built, { baseUrl: io.env.HOKUSAI_BASE_URL ?? 'https://api.hokus.ai', apiKey });
        if (outSpec !== '-') { mkdirSync(dirname(outputPath!), { recursive: true }); writeFileSync(outputPath!, output); }
      }
    } else if (outSpec === '-') io.writeStdout(output);
    else { mkdirSync(dirname(outputPath!), { recursive: true }); writeFileSync(outputPath!, output); }
    try { saveState?.(); }
    catch (error) { diag.warn(`could not save incremental state: ${(error as Error).message}`); }
    context.summaryLines.push(`report ${resolvedGithub.owner}/${resolvedGithub.repo}`, `PRs ${draft.prs.length}`, `lookback ${draft.scan.lookback_days} days`);
    return { exitCode: EXIT_OK, rowCount: draft.prs.length, outputPath, summaryLines: context.summaryLines };
  } catch (error) {
    if (error instanceof ScanInputError || error instanceof IntegrationBranchError || error instanceof RetrospectiveUnavailableError) { diag.error(error.message); return { exitCode: EXIT_INVALID_INPUT, rowCount: 0, outputPath: null, summaryLines: [] }; }
    if (error instanceof ScanUpstreamError) { diag.error(error.message); return { exitCode: EXIT_UPSTREAM, rowCount: 0, outputPath: null, summaryLines: [] }; }
    diag.error(`unexpected: ${(error as Error).message}`);
    return { exitCode: EXIT_INTERNAL, rowCount: 0, outputPath: null, summaryLines: [] };
  } finally {
    if (temporaryRepo) rmSync(temporaryRepo, { recursive: true, force: true });
  }
}

function parsePositiveInteger(value: string | undefined, fallback: number, name: string, maximum: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) throw new ScanInputError(`${name} must be an integer from 1 to ${maximum}`);
  return parsed;
}
function parseGithubTarget(value: string | undefined): ({ owner: string; repo: string; url?: string }) | null {
  if (!value) return null;
  const match = value.match(/^(?:https?:\/\/github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})(?:\.git)?\/?$/i);
  if (!match || match[2] === '.' || match[2] === '..') throw new ScanInputError('repository must be a GitHub URL or owner/name');
  return { owner: match[1]!, repo: match[2]!, url: `https://github.com/${match[1]}/${match[2]}.git` };
}

// ── Preconditions on the ambient world (CLI shell, not core) ───────────────

function resolveRepoDir(raw: string | undefined): string {
  const repoDir = resolve(validateRepoDir(raw));
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    throw new ScanInputError('--repo path does not exist');
  }
  const inside = execArgvCommand('git', ['-C', repoDir, 'rev-parse', '--is-inside-work-tree']);
  if (inside.exitCode !== 0 || inside.stdout.toString().trim() !== 'true') {
    throw new ScanInputError('--repo is not a git working tree');
  }
  const shallow = execArgvCommand('git', ['-C', repoDir, 'rev-parse', '--is-shallow-repository']);
  if (shallow.stdout.toString().trim() === 'true') {
    throw new ScanInputError('repository is a shallow clone; checkout with fetch-depth: 0');
  }
  return repoDir;
}

function detectGithubRepo(repoDir: string): GithubRepoRef | null {
  const result = execArgvCommand('git', ['-C', repoDir, 'remote', 'get-url', 'origin']);
  if (result.exitCode !== 0) return null;
  const match = result.stdout.toString().trim().match(/[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/);
  if (!match) return null;
  return { owner: match[1] as string, repo: match[2] as string };
}

function requireGithubRepo(
  context: CommandContext,
  repoDir: string,
  explicit: GithubRepoRef | undefined,
): GithubRepoRef {
  if (explicit) return explicit;
  const detected = detectGithubRepo(repoDir);
  if (!detected) {
    throw new ScanInputError('cannot detect owner/name from the origin remote; pass --github-repo');
  }
  makeDiagnostics(context).info(
    `github repo detected from origin remote: ${detected.owner}/${detected.repo}`,
  );
  return detected;
}

// ── label ──────────────────────────────────────────────────────────────────

interface LabelParams {
  repoDir: string;
  offline: boolean;
  asOf: Date | undefined;
  integrationBranch: string;
  integrationMode: IntegrationMode;
  githubRepo: GithubRepoRef | undefined;
  prUrl: string | undefined;
  horizons: HorizonDays[];
  maxPrs: number;
  includeLinkedReferences: false | undefined;
}

function parseOutcomePrs(path: string | undefined): OutcomePr[] {
  if (!path) throw new ScanInputError('outcomes requires --prs <json file>');
  let rows: unknown;
  try { rows = JSON.parse(readFileSync(resolve(path), 'utf8')); } catch { throw new ScanInputError('--prs must point to valid JSON'); }
  if (!Array.isArray(rows)) throw new ScanInputError('--prs must hold a JSON array');
  return rows.map((row: Partial<OutcomePr> | null) => {
    if (!Number.isInteger(row?.pr_number) || row!.pr_number! < 1 || !/^[0-9a-f]{40}$/.test(String(row!.merge_sha))) {
      throw new ScanInputError('each --prs item needs a pr_number and a 40-character merge_sha');
    }
    return { pr_number: row!.pr_number!, merge_sha: row!.merge_sha! };
  });
}

function runOutcomes(
  context: CommandContext,
  values: Record<string, string | boolean | string[] | undefined>,
  repoDir: string,
  asOf: Date,
): { output: string; rowCount: number } {
  if (values.offline === true) throw new ScanInputError('outcomes reads later PRs from GitHub and cannot run --offline');
  const definition = values.definition as string | undefined;
  if (!definition || !Object.hasOwn(CORRECTIVE_REWORK_DEFINITIONS, definition)) {
    throw new ScanInputError(`--definition must be one of ${Object.keys(CORRECTIVE_REWORK_DEFINITIONS).join(', ')}`);
  }
  const [horizonDays, ...others] = validateHorizons((values.horizon as string | undefined) ?? '30');
  if (!horizonDays || others.length) throw new ScanInputError('--horizon takes one of 14, 30, 60');
  const githubRepo = validateGithubRepo(values['github-repo'] as string | undefined);
  if (!githubRepo) throw new ScanInputError('outcomes requires --github-repo <owner/name>');
  const prs = parseOutcomePrs(values.prs as string | undefined);
  const diag = makeDiagnostics(context);
  const rateLimitWait: RateLimitWait | undefined = values['wait-on-rate-limit'] === true
    ? { maxWaitMs: 2 * 60 * 60 * 1000, onWait: (ms) => diag.warn(`GitHub rate limit reached; waiting ${Math.ceil(ms / 1000)}s`) }
    : undefined;
  const { target, deps } = buildLabellerWorld(context, {
    repoDir, offline: false, asOf, githubRepo, integrationMode: 'direct', rateLimitWait,
    integrationBranch: validateIntegrationBranch(values.branch as string | undefined, 'direct'),
  });
  const { graphql } = createDefaultScanGitHubClient({ ...githubRepo, repoDir, ...(context.token ? { token: context.token } : {}) }, { rateLimitWait });
  if (!graphql) throw new ScanUpstreamError('GitHub GraphQL is unavailable');
  const rows = collectOutcomes({
    target, runGit: deps.runGit, graphql, prs, definition, horizonDays, asOf,
    onDiagnostic: (line) => diag.info(line.replace(/^(info|warn|error): /, '')),
  });
  return { output: rows.map((row) => `${JSON.stringify(row)}\n`).join(''), rowCount: rows.length };
}

function buildLabellerWorld(
  context: CommandContext,
  params: Pick<LabelParams, 'repoDir' | 'offline' | 'asOf' | 'integrationBranch' | 'githubRepo'> & { integrationMode?: IntegrationMode; rateLimitWait?: RateLimitWait | undefined },
): { target: SurvivalLabellerTarget; deps: SurvivalLabellerDeps } {
  const diag = makeDiagnostics(context);
  const githubRepo = requireGithubRepo(context, params.repoDir, params.githubRepo);
  const target: SurvivalLabellerTarget = {
    owner: githubRepo.owner,
    repo: githubRepo.repo,
    integrationBranch: params.integrationBranch,
    integrationMode: params.integrationMode ?? 'promotion',
    repoDir: params.repoDir,
    ...(context.token !== undefined ? { token: context.token } : {}),
  };
  const asOf = params.asOf;
  const deps = createDefaultDeps(target, {
    strictUpstream: true,
    ...(asOf ? { now: () => asOf } : {}),
    rateLimitWait: params.rateLimitWait,
  });
  if (params.offline) {
    deps.github = createOfflineGitHubClient();
  }
  deps.onDiagnostic = (message) => diag.warn(message);
  return { target, deps };
}

function collectLabels(
  context: CommandContext,
  params: LabelParams,
  prFilter?: (pr: MergedPrRef) => boolean,
): ArbiterSurvivalLabelV1[] {
  const diag = makeDiagnostics(context);
  const { target, deps } = buildLabellerWorld(context, params);
  const allMergedPrs = enumerateMergedPrs(target, deps, { maxCount: params.maxPrs });

  let prs: MergedPrRef[];
  if (params.prUrl !== undefined) {
    const resolved = resolveMergedPr(target, deps, params.prUrl, { searchLimit: params.maxPrs });
    if (isSkippedPr(resolved)) {
      if (resolved.reason === 'unmerged_pr') {
        throw new ScanInputError(`${resolved.prUrl}: ${resolved.detail}`);
      }
      throw new ScanInputError(`${resolved.prUrl}: inaccessible history (${resolved.detail})`);
    }
    prs = [resolved];
  } else {
    prs = sortMergedPrsForEmission(allMergedPrs);
    if (prFilter) prs = prs.filter(prFilter);
  }

  const labels: ArbiterSurvivalLabelV1[] = [];
  for (const pr of prs) {
    try {
      labels.push(...labelMergedPr(target, deps, pr, {
        horizons: params.horizons,
        allMergedPrs,
        ...(params.includeLinkedReferences === undefined
          ? {}
          : { includeLinkedReferences: params.includeLinkedReferences }),
      }));
    } catch (error) {
      if (error instanceof ScanUpstreamError) throw error;
      diag.error(`failed to label ${pr.prUrl}: ${String(error)}`);
    }
  }

  const summary = summarizeLabels(`${target.owner}/${target.repo}`, labels);
  diag.info(`summary ${JSON.stringify(summary)}`);
  for (const [horizon, bucket] of Object.entries(summary.horizons)) {
    context.summaryLines.push(
      `${horizon}d: ${bucket.rows} rows, ${bucket.missing} missing, survival_rate ${bucket.survival_rate ?? 'n/a'}`,
    );
  }
  return labels;
}

function runLabel(context: CommandContext, params: LabelParams): { output: string; rowCount: number } {
  const labels = collectLabels(context, params);
  return { output: serializeSurvivalLabels(labels), rowCount: labels.length };
}

// ── extract ────────────────────────────────────────────────────────────────

interface ExtractParams {
  repoDir: string;
  offline: boolean;
  prNumber: number;
  baseRef: string | undefined;
  configPath: string | undefined;
}

function runExtract(context: CommandContext, params: ExtractParams): { output: string; rowCount: number } {
  const diag = makeDiagnostics(context);
  const features = extractCandidateFeatures({
    checkoutDir: params.repoDir,
    prNumber: params.prNumber,
    baseRef: params.baseRef,
    offline: params.offline,
    configPath: params.configPath,
    onDiagnostic: (message) => diag.warn(message),
  });
  return { output: serializeCandidateFeatures(features), rowCount: 1 };
}

// ── scan (label one PR + extract, combined) ────────────────────────────────

interface CombinedParams extends ExtractParams {
  asOf: Date | undefined;
  integrationBranch: string;
  integrationMode: IntegrationMode;
  githubRepo: GithubRepoRef | undefined;
  horizons: HorizonDays[];
  maxPrs: number;
  includeLinkedReferences: false | undefined;
}

function runCombinedScan(
  context: CommandContext,
  params: CombinedParams,
): { output: string; rowCount: number } {
  const labels = collectLabels(
    context,
    { ...params, prUrl: undefined },
    (pr) => pr.prNumber === params.prNumber,
  );
  if (labels.length === 0) {
    throw new ScanInputError(
      `PR #${params.prNumber} not found on ${params.integrationBranch} within --max-prs ${params.maxPrs}`,
    );
  }
  const features = extractCandidateFeatures({
    checkoutDir: params.repoDir,
    prNumber: params.prNumber,
    baseRef: params.baseRef,
    offline: params.offline,
    configPath: params.configPath,
    onDiagnostic: (message) => makeDiagnostics(context).warn(message),
  });
  const combined = {
    scan_contract: SCAN_CONTRACT,
    candidate_features: features,
    survival_labels: labels,
  };
  return { output: `${JSON.stringify(combined, null, 2)}\n`, rowCount: labels.length };
}
