/**
 * Descriptive repo reports from a finished corpus run (HOK-3656).
 *
 * A corpus run already holds everything a report scan would fetch: the PR
 * records, the captured PR evidence, the S2 survival labels, the merge-time
 * feature columns and a local clone. This module turns one repo's corpus
 * directory into an `arbiter_report/v2` with the retrospective unavailable,
 * using the scanner's own attribution engine, feature extractor, label
 * projection and emitter. It makes no GitHub calls and no model calls: the
 * clone is read with lazy fetching disabled, so a missing object leaves that
 * PR's diff features unknown instead of reaching the network.
 *
 * Agent attribution (`agent_at_merge` and the agent's name in
 * `attribution.harness`, HOK-3686), the bot flags and the cr-0.2.0
 * targets come from {@link measureCorpusRepo}, the same measurement the open
 * dataset export uses (HOK-3681). Targets are the stored corrective labels,
 * never recomputed.
 *
 * Raw text (titles, bodies, commit messages) is read from the local evidence
 * only to derive attribution and bucketed features, as a scan does. None of it
 * reaches the report: the closed v2 schema has no field that could hold it.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  HORIZONS,
  projectSurvivalLabel,
  type ArbiterReportV1,
  type ArbiterSurvivalLabelV1,
  type HorizonDays,
  type PrRowV2,
  type PrTargetV2,
  type ReportPolicy,
  type SurvivalLabelProjectionV1,
} from '@hokusai/core';
import { attributePullRequest, resolveAttributionConfig, toReportAttribution } from '../attribution/engine.js';
import type { PublicAgentAttribution } from '../attribution/public-agents.js';
import { extractCandidateFeatures } from '../candidate-features.js';
import { emitReportV2, buildReportDraft } from '../report/build.js';
import { DEFAULT_REPORT_POLICY } from '../report/suppression.js';
import { buildRetrospective } from '../retrospective/results.js';
import { NULL_STATIC_FEATURES } from '../shadow/scorer.js';
import { CORRECTIVE_LABELLER_VERSION } from './corrective.js';
import { chunkNumbers } from './feature-capture.js';
import { readRecords, loadEvidenceChunk } from './feature-run.js';
import { bodyAt, titleAt } from './features.js';
import { CORPUS_LABEL_DEFINITION, agentAtMergeOf, measureCorpusRepo, readGzipJsonl, type CorpusPrMeasure } from './pr-measure.js';

export const CORPUS_REPO_REPORT_VERSION = '2.1.0';
const DAY_MS = 86_400_000;

export interface CorpusRepoReportInput {
  /** `owner/name`. */
  repo: string;
  /** The repo's corpus directory: `<cache-dir>/<owner>__<name>`. */
  repoDir: string;
  /** Report window: PRs merged in `[mergedFrom, mergedUntil)`. ISO dates or timestamps. */
  mergedFrom: string;
  mergedUntil: string;
  /** The labels' as-of time; also the report's scan time, so equal inputs give equal bytes. */
  asOf: string;
  scannerVersion: string;
  horizons?: readonly HorizonDays[];
  policy?: ReportPolicy;
  /**
   * An earlier report for this repo (its JSON). A PR in it keeps its diff
   * features, which depend only on the merge and the merge-time text, instead of
   * reading the diff again. Attribution, labels and targets are always rebuilt.
   */
  featuresFrom?: string | undefined;
}

export interface CorpusRepoReportResult {
  /** The validated, canonical `arbiter_report/v2` JSON. */
  json: string;
  prs: number;
  /** PRs with no captured evidence: attribution and text features from git alone. */
  without_evidence: number;
  /** PRs whose diff could not be read from the local clone. */
  without_diff: number;
  /** PR × horizon labels missing from the S2 file. */
  missing_labels: number;
}

type ReportAttribution = ArbiterReportV1['prs'][number]['attribution'];
type AttributionMethod = ReportAttribution['agent']['methods'][number];

/** The report's closed method list has one name for a tool signature in commits or the body. */
const METHOD_OF_SIGNAL: Record<PublicAgentAttribution['signals'][number], AttributionMethod> = {
  bot_account: 'bot_author',
  branch_prefix: 'branch_prefix',
  pr_body_footer: 'commit_signature',
  co_author_trailer: 'co_authored_by_trailer',
  commit_author: 'commit_signature',
  commit_trailer: 'commit_signature',
  landing_trailer: 'commit_signature',
  owner_label: 'pr_label',
  coder_route: 'first_party_route_metadata',
  general_co_author: 'co_authored_by_trailer',
  general_branch: 'branch_prefix',
  autofix_co_author: 'co_authored_by_trailer',
};

/**
 * The scanner's attribution with the agent named as the open dataset names it
 * (HOK-3686). `harness.id` is the public attribution's agent (`multiple` when
 * several tools left marks, HOK-3784), and null unless
 * `agent_at_merge` is `agent`, so the two never disagree. A named PR is also an
 * identified agent PR; otherwise the scanner's agent evidence stands, since it
 * covers disclosures that name no tool. The model is the scanner's.
 */
export function withNamedAgent(scanner: ReportAttribution, measure: Pick<CorpusPrMeasure, 'leaderboard_agent' | 'attribution'>): ReportAttribution {
  const id = measure.leaderboard_agent;
  if (!id) return { ...scanner, harness: { id: null, confidence: null, methods: [] } };
  const { signals } = measure.attribution;
  const methods = [...new Set(signals.map((signal) => METHOD_OF_SIGNAL[signal]))].sort();
  const confidence = signals.includes('coder_route') ? 1 : measure.attribution.confidence === 'high' ? 0.8 : 0.5;
  return {
    ...scanner,
    agent: scanner.agent.status === 'agent' ? scanner.agent : { status: 'agent', confidence: 1, methods },
    harness: { id, confidence, methods },
  };
}

/** The report target for one stored outcome: resolved is mature, unresolved is missing. */
export function targetOf(horizon: HorizonDays, outcome: CorpusPrMeasure['outcomes'][number] | undefined): PrTargetV2 {
  const base = { target: CORPUS_LABEL_DEFINITION, horizon_days: horizon } as const;
  if (outcome?.status === 'resolved') return { ...base, status: 'mature', positive: outcome.corrective };
  return { ...base, status: outcome?.status === 'immature' ? 'immature' : 'missing', positive: null };
}

type ReportFeatures = ArbiterReportV1['prs'][number]['features'];

/** Features by PR number and merge time, from an earlier report under the same feature contract. */
function earlierFeatures(json: string | undefined, repo: string): Map<string, ReportFeatures> {
  if (json === undefined) return new Map();
  const report = JSON.parse(json) as Pick<ArbiterReportV1, 'repo' | 'scan' | 'prs'>;
  if (`${report.repo.owner}/${report.repo.name}` !== repo) throw new Error(`${repo}: the earlier report is for another repo`);
  if (report.scan.contracts.candidate_features !== 'candidate_features/v1') throw new Error(`${repo}: the earlier report uses another feature contract`);
  return new Map(report.prs.map((pr) => [`${pr.pr_number}:${Date.parse(pr.merged_at)}`, pr.features]));
}

export function buildCorpusRepoReport(input: CorpusRepoReportInput): CorpusRepoReportResult {
  const [owner, name] = input.repo.split('/') as [string, string];
  if (!owner || !name) throw new Error(`repo must be owner/name, got ${input.repo}`);
  const { repoDir } = input;
  for (const file of ['enumeration.json', 'prs.jsonl', 's2.jsonl.gz', 'features.jsonl.gz', `corrective.${CORPUS_LABEL_DEFINITION}.jsonl.gz`, 'repo.git']) {
    if (!existsSync(join(repoDir, file))) throw new Error(`${input.repo}: missing ${file}; the corpus run is incomplete`);
  }
  const horizons = [...(input.horizons ?? HORIZONS)].sort((a, b) => a - b);
  const policy = input.policy ?? DEFAULT_REPORT_POLICY;
  const from = new Date(input.mergedFrom);
  const until = new Date(input.mergedUntil);
  const asOf = new Date(input.asOf);
  for (const [label, date] of [['mergedFrom', from], ['mergedUntil', until], ['asOf', asOf]] as const) {
    if (!Number.isFinite(date.getTime())) throw new Error(`invalid ${label}`);
  }
  const { branch } = JSON.parse(readFileSync(join(repoDir, 'enumeration.json'), 'utf8')) as { branch: string };
  const gitDir = join(repoDir, 'repo.git');

  // Every PR in the directory is measured (a PR listed twice is refused), then
  // the report keeps one row per PR in the window.
  const measures = new Map(measureCorpusRepo({ repoDir, asOf: asOf.toISOString(), horizons }).map((m) => [m.pr_number, m]));
  const records = readRecords(repoDir).filter((record) => {
    const at = Date.parse(record.merged_at);
    return at >= from.getTime() && at < until.getTime();
  });

  // Projected as they are read: the projection hashes the full label, and only it is kept.
  const inWindow = new Set(records.map((record) => record.pr_url));
  const labelsByPr = new Map<string, Map<number, SurvivalLabelProjectionV1>>();
  for (const row of readGzipJsonl<ArbiterSurvivalLabelV1>(join(repoDir, 's2.jsonl.gz'))) {
    if (!inWindow.has(row.prUrl)) continue;
    const byHorizon = labelsByPr.get(row.prUrl) ?? new Map<number, SurvivalLabelProjectionV1>();
    byHorizon.set(row.horizon_days, projectSurvivalLabel(row));
    labelsByPr.set(row.prUrl, byHorizon);
  }

  const config = resolveAttributionConfig({});
  const earlier = earlierFeatures(input.featuresFrom, input.repo);
  const rows: ArbiterReportV1['prs'] = [];
  const cohort: { pr_number: number; merge_sha: string; merged_at: string }[] = [];
  const evidenceRows: { pr_number: number; merge_sha: string; agent_at_merge: PrRowV2['agent_at_merge'] }[] = [];
  let withoutEvidence = 0;
  let withoutDiff = 0;
  let missingLabels = 0;

  // The CLI sets GIT_NO_LAZY_FETCH=1 so git never fetches a missing object
  // from the blobless clone: an unreadable diff stays unknown.
  {
    const byNumber = new Map(records.map((record) => [record.pr_number, record]));
    for (const chunk of chunkNumbers(records.map((record) => record.pr_number))) {
      const { evidence } = loadEvidenceChunk(repoDir, chunk);
      for (const number of chunk) {
        const record = byNumber.get(number)!;
        const ev = evidence.get(number) ?? null;
        if (!ev) withoutEvidence++;
        const title = ev ? titleAt(ev, record.merged_at) : '';
        const body = ev ? bodyAt(ev, record.merged_at) : null;
        const attribution = withNamedAgent(toReportAttribution(attributePullRequest({
          number,
          authorLogin: record.author_login,
          authorType: record.author_type,
          headRef: ev?.head_ref ?? '',
          labels: record.labels,
          mergedAt: record.merged_at,
          commitMessages: ev ? ev.commits.map((commit) => commit.message) : [],
          body,
          headSha: record.head_sha ?? '',
        }, config)), measures.get(number)!);
        const features = earlier.get(`${number}:${Date.parse(record.merged_at)}`) ?? extractCandidateFeatures({
          checkoutDir: gitDir,
          prNumber: number,
          baseRef: `${record.merge_sha}^1`,
          headRef: record.merge_sha,
          offline: true,
          staticFeatures: NULL_STATIC_FEATURES,
          contract: { taskText: `${title}\n\n${body ?? ''}` },
        });
        if (features.loc_touched === null) withoutDiff++;
        const byHorizon = labelsByPr.get(record.pr_url);
        const labels = horizons.flatMap((horizon) => {
          const label = byHorizon?.get(horizon);
          if (!label) { missingLabels++; return []; }
          return [label];
        });
        rows.push({ pr_number: number, merged_at: record.merged_at, attribution, features, labels, cost: null, prediction: null });
        cohort.push({ pr_number: number, merge_sha: record.merge_sha, merged_at: record.merged_at });
        evidenceRows.push({ pr_number: number, merge_sha: record.merge_sha, agent_at_merge: agentAtMergeOf(measures.get(number)!) });
      }
    }
  }

  const dates = rows.map((row) => row.merged_at).sort();
  const draft = buildReportDraft({
    owner, repo: name, integrationBranch: branch, scannerVersion: input.scannerVersion,
    scannedAt: asOf.toISOString(), asOf: asOf.toISOString(),
    lookbackDays: Math.round((until.getTime() - from.getTime()) / DAY_MS),
    mergedFrom: dates[0] ?? from.toISOString(), mergedTo: until.toISOString(), horizons, prs: rows, policy,
  });
  // No model scores these PRs: the retrospective is unavailable, with no predictions and no targets.
  const build = buildRetrospective({
    scoring: { status: 'unavailable', reasons: ['no_artifact'], failed_checks: ['artifact_missing'] },
    prs: [...cohort].sort((a, b) => a.merged_at.localeCompare(b.merged_at) || a.pr_number - b.pr_number),
    evidence: evidenceRows,
    labels: { s2Labels: [], repairPairs: [], envelope: { labeller_version: CORRECTIVE_LABELLER_VERSION, integration_branch: branch, as_of: asOf.toISOString(), computed_at: asOf.toISOString() } },
    policy, dataOrigin: 'scan', horizons,
  });
  // The retrospective stays unavailable, but each PR carries its stored
  // corrective outcome and the dataset's bot flags.
  build.prs = build.prs.map((pr) => {
    const measure = measures.get(pr.pr_number)!;
    return {
      ...pr,
      author_is_bot: measure.bot,
      dependency_bot: measure.dependency_bot,
      targets: horizons.map((horizon) => targetOf(horizon, measure.outcomes[horizon])),
    };
  });
  const json = emitReportV2(draft, { build, dataOrigin: 'scan' }, policy);
  return { json, prs: rows.length, without_evidence: withoutEvidence, without_diff: withoutDiff, missing_labels: missingLabels };
}

export interface RepoReportCliIO {
  writeStdout: (text: string) => void;
  writeStderr: (text: string) => void;
  cwd: string;
}

/**
 * `hokusai-scan corpus-repo-report --cache-dir <corpus> --repo <owner/name> [--repo ...]
 *   --merged-from <date> --merged-until <date> --as-of <iso> --out <dir>
 *   [--reuse-features <dir of earlier reports>]`
 *
 * Writes `<out>/<owner>__<name>.json` (the report) and `<owner>__<name>.summary.json`
 * (counts only) for each repo. A repo that fails is reported and the rest continue.
 */
export function runCorpusRepoReportCli(argv: readonly string[], io: RepoReportCliIO, scannerVersion: string): { exitCode: number } {
  let values: { 'cache-dir'?: string; repo?: string[]; 'merged-from'?: string; 'merged-until'?: string; 'as-of'?: string; out?: string; 'reuse-features'?: string };
  try {
    ({ values } = parseArgs({
      args: [...argv], strict: true, allowPositionals: false,
      options: { 'cache-dir': { type: 'string' }, repo: { type: 'string', multiple: true }, 'merged-from': { type: 'string' }, 'merged-until': { type: 'string' }, 'as-of': { type: 'string' }, out: { type: 'string' }, 'reuse-features': { type: 'string' } },
    }));
  } catch (error) {
    io.writeStderr(`error: ${(error as Error).message}\n`);
    return { exitCode: 2 };
  }
  const { 'cache-dir': cacheDir, repo: repos, 'merged-from': mergedFrom, 'merged-until': mergedUntil, 'as-of': asOf, out } = values;
  if (!cacheDir || !repos?.length || !mergedFrom || !mergedUntil || !asOf || !out) {
    io.writeStderr('error: corpus-repo-report needs --cache-dir, --repo, --merged-from, --merged-until, --as-of and --out\n');
    return { exitCode: 2 };
  }
  const outDir = resolve(io.cwd, out);
  mkdirSync(outDir, { recursive: true });
  let failures = 0;
  for (const repo of repos) {
    const slug = repo.replace('/', '__');
    try {
      const started = Date.now();
      const reuse = values['reuse-features'];
      const featuresFrom = reuse === undefined ? undefined : readFileSync(join(resolve(io.cwd, reuse), `${slug}.json`), 'utf8');
      const result = buildCorpusRepoReport({ repo, repoDir: join(resolve(io.cwd, cacheDir), slug), mergedFrom, mergedUntil, asOf, scannerVersion, featuresFrom });
      writeFileSync(join(outDir, `${slug}.json`), result.json);
      const { json, ...counts } = result;
      writeFileSync(join(outDir, `${slug}.summary.json`), `${JSON.stringify({ repo, report_version: CORPUS_REPO_REPORT_VERSION, sha256: createHash('sha256').update(json).digest('hex'), seconds: (Date.now() - started) / 1000, ...counts }, null, 2)}\n`);
      io.writeStdout(`info: ${repo}: ${counts.prs} PRs\n`);
    } catch (error) {
      failures++;
      io.writeStderr(`error: ${repo}: ${(error as Error).message.slice(0, 400)}\n`);
    }
  }
  return { exitCode: failures ? 3 : 0 };
}
