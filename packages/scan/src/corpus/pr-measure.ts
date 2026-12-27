/**
 * One measurement of each corpus PR, shared by the open dataset export
 * (`scripts/corpus/measure-pilot.mjs`) and the hosted repo reports
 * (`corpus-repo-report`), so the two cannot disagree (HOK-3681).
 *
 * For each PR it gives the public agent attribution (protocol 2.0.0), the bot
 * flags from the merge-time feature row, and the corrective-rework outcome at
 * each horizon, read as stored in `corrective.<definition>.jsonl.gz`. It never
 * recomputes a label.
 *
 * It refuses an inconsistent corpus directory rather than measure part of it:
 * labels from another definition or as-of, corrective rows that do not match
 * their S2 labels, a cohort with missing or duplicate PRs, or feature and
 * evidence rows for a different merge.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { canonicalHash, type ArbiterSurvivalLabelV1, type CorrectiveReworkLabelV1 } from '@hokusai/core';
import { attributePublicAgent, type AttributedAgent, type PublicAgentAttribution } from '../attribution/public-agents.js';
import type { CorpusPrRecord } from './enumerate.js';
import { chunkNumbers } from './feature-capture.js';
import { loadEvidenceChunk, readRecords } from './feature-run.js';
import { bodyAt, labelsAt, titleAt } from './features.js';

export const CORPUS_LABEL_DEFINITION = 'cr-0.2.0';
const DAY_MS = 86_400_000;

export interface CorpusPrOutcome {
  /** The stored corrective label; null unless resolved. */
  corrective: boolean | null;
  /** `immature`: the horizon had not passed by as-of. `unresolved`: it had, but the label is null. */
  status: 'resolved' | 'immature' | 'unresolved';
}

export interface CorpusPrMeasure {
  pr_number: number;
  merge_sha: string;
  base_sha: string;
  merged_at: string;
  author_login: string | null;
  author_type: string | null;
  /** Neither a dependency bot nor any other bot. */
  primary: boolean;
  /** `segment.author.dependency_bot`. */
  dependency_bot: boolean;
  /** `feature.author.is_bot`. */
  bot: boolean;
  /** Whether evidence was captured for the PR. */
  captured: boolean;
  has_text: { title: boolean; body: boolean; diff: boolean };
  attribution: PublicAgentAttribution;
  /** The named agent, or `multiple`; never for a dependency bot. */
  leaderboard_agent: AttributedAgent | null;
  outcomes: Record<number, CorpusPrOutcome>;
}

export interface MeasureCorpusRepoInput {
  /** The repo's corpus directory: `<cache-dir>/<owner>__<name>`. */
  repoDir: string;
  /** The labels' as-of time. Every corrective row must carry it. */
  asOf: string;
  horizons: readonly number[];
  /** Corrective definition; the file read is `corrective.<definition>.jsonl.gz`. */
  definition?: string;
}

type FeatureRow = { pr_number: number; merge_sha: string; as_of: string; features: Record<string, unknown> };

/**
 * Each row of a gzipped JSONL file, every member of a multi-member file.
 * Lines are decoded one at a time: a large repo's S2 file decompresses past
 * the longest string Node can hold.
 */
export function* readGzipJsonl<T>(path: string): Generator<T> {
  const raw = gunzipSync(readFileSync(path));
  for (let start = 0; start < raw.length; ) {
    const end = raw.indexOf(0x0a, start);
    const stop = end === -1 ? raw.length : end;
    if (stop > start) yield JSON.parse(raw.toString('utf8', start, stop)) as T;
    start = stop + 1;
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const prNumberOf = (prUrl: string) => Number(prUrl.split('/').at(-1));

/**
 * The landing commit message of each non-batched merge, read from the local
 * clone. Callers set GIT_NO_LAZY_FETCH=1 so a blobless clone never fetches.
 */
function landingMessages(repoDir: string, records: readonly CorpusPrRecord[]): Map<string, string> {
  const shas = [...new Set(records.filter((r) => !r.batched).map((r) => r.merge_sha))];
  if (shas.some((s) => !/^[0-9a-f]{40}$/.test(s))) throw new Error('Invalid SHA');
  if (!shas.length) return new Map();
  const parts = execFileSync('git', ['-C', join(repoDir, 'repo.git'), 'log', '--no-walk=unsorted', '--stdin', '--format=%H%x00%B', '-z'], {
    input: shas.join('\n') + '\n',
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }).split('\0');
  const map = new Map<string, string>();
  for (let i = 0; i < parts.length - 1; i += 2) map.set(parts[i]!, parts[i + 1]!);
  if (shas.some((s) => !map.has(s))) throw new Error('Missing landing history');
  return map;
}

/** Every PR in the corpus directory, in `prs.jsonl` order. */
export function measureCorpusRepo(input: MeasureCorpusRepoInput): CorpusPrMeasure[] {
  const { repoDir, horizons } = input;
  const definition = input.definition ?? CORPUS_LABEL_DEFINITION;
  const asOfMs = Date.parse(input.asOf);
  if (!Number.isFinite(asOfMs)) throw new Error('invalid asOf');

  const records = readRecords(repoDir);
  const index = new Map(records.map((r) => [r.pr_number, r]));
  const featureRows = [...readGzipJsonl<FeatureRow>(join(repoDir, 'features.jsonl.gz'))];
  const features = new Map(featureRows.map((r) => [r.pr_number, r]));
  const corrections = [...readGzipJsonl<CorrectiveReworkLabelV1>(join(repoDir, `corrective.${definition}.jsonl.gz`))];
  if (corrections.some((r) => r.envelope.definition_version !== definition || Date.parse(r.envelope.as_of) !== asOfMs))
    throw new Error('Label provenance mismatch');
  const labels = new Map(corrections.map((r) => [`${prNumberOf(r.prUrl)}:${r.horizon_days}`, r]));
  if (
    labels.size !== corrections.length ||
    labels.size !== records.length * horizons.length ||
    index.size !== records.length ||
    features.size !== featureRows.length
  )
    throw new Error('Incomplete or duplicate cohort identity');

  let baseCount = 0;
  const checkedBaseLabels = new Set<string>();
  for (const row of readGzipJsonl<ArbiterSurvivalLabelV1>(join(repoDir, 's2.jsonl.gz'))) {
    const key = `${prNumberOf(row.prUrl)}:${row.horizon_days}`;
    if (checkedBaseLabels.has(key) || labels.get(key)?.base_label_hash !== canonicalHash(row))
      throw new Error('Corrective row does not match its S2 label');
    checkedBaseLabels.add(key);
    baseCount++;
  }
  if (baseCount !== labels.size) throw new Error('Incomplete S2 label census');

  const landing = landingMessages(repoDir, records);
  const out: CorpusPrMeasure[] = [];
  for (const chunk of chunkNumbers([...index.keys()])) {
    const { evidence } = loadEvidenceChunk(repoDir, chunk);
    for (const n of chunk) {
      const r = index.get(n)!;
      const e = evidence.get(n) ?? null;
      const f = features.get(n);
      const mergedAt = r.merged_at;
      if (!f || f.merge_sha !== r.merge_sha || Date.parse(f.as_of) !== Date.parse(mergedAt))
        throw new Error('Feature identity mismatch');
      if (e?.merged_at && Date.parse(e.merged_at) !== Date.parse(mergedAt)) throw new Error('Evidence identity mismatch');
      // Batch corpus captures store complete evidence and timeline in separate files
      // without the strict single-PR helper's history_complete flags.
      const title = e && !e.renames.some((event) => !event.from || !event.to) ? titleAt(e, mergedAt) : null;
      const body = e ? bodyAt(e, mergedAt) : null;
      // Text is trusted only when it is the text the merge-time features hashed.
      const safeTitle = typeof title === 'string' && f.features['feature.content.title_sha256'] === sha256(title) ? title : null;
      const safeBody = typeof body === 'string' && f.features['feature.content.body_sha256'] === sha256(body) ? body : null;
      const attribution = attributePublicAgent({
        authorLogin: r.author_login,
        authorType: r.author_type,
        headRef: e?.head_ref ?? null,
        headSha: r.head_sha,
        title: safeTitle,
        body: safeBody,
        labels: e ? (labelsAt(e, mergedAt) ?? []) : [],
        commits: e?.commits.map((c) => ({ message: c.message, authorEmail: c.author_email, authorLogin: c.author_login })) ?? [],
        landingMessage: r.batched ? null : (landing.get(r.merge_sha) ?? null),
      });
      const dependencyBot = f.features['segment.author.dependency_bot'] === true;
      const bot = f.features['feature.author.is_bot'] === true;
      const outcomes: Record<number, CorpusPrOutcome> = {};
      for (const h of horizons) {
        const canResolve = (asOfMs - Date.parse(mergedAt)) / DAY_MS >= h;
        const label = labels.get(`${n}:${h}`);
        if (!canResolve && label?.corrective != null) throw new Error('Immature label resolved');
        const corrective = canResolve ? (label?.corrective ?? null) : null;
        outcomes[h] = { corrective, status: !canResolve ? 'immature' : corrective === null ? 'unresolved' : 'resolved' };
      }
      out.push({
        pr_number: n,
        merge_sha: r.merge_sha,
        base_sha: r.base_sha,
        merged_at: mergedAt,
        author_login: r.author_login,
        author_type: r.author_type,
        primary: !dependencyBot && !bot,
        dependency_bot: dependencyBot,
        bot,
        captured: e !== null,
        has_text: { title: safeTitle !== null, body: safeBody !== null, diff: typeof f.features['feature.content.diff_sha256'] === 'string' },
        attribution,
        leaderboard_agent: dependencyBot ? null : attribution.agent,
        outcomes,
      });
    }
  }
  return out;
}

/**
 * `agent_at_merge` for a report row: `agent` when the public attribution names
 * an agent (never for a dependency bot); `not_agent_signal` when nothing was
 * named, no agent signal was found and the author is known; `unknown`
 * otherwise, including inherited agent signals and a mark that an editor adds
 * without agent use. Several agents are still `agent`.
 */
export function agentAtMergeOf(measure: Pick<CorpusPrMeasure, 'leaderboard_agent' | 'attribution' | 'author_login' | 'author_type'>): 'agent' | 'not_agent_signal' | 'unknown' {
  if (measure.leaderboard_agent) return 'agent';
  const noSignal = measure.attribution.agent === null && measure.attribution.unknownReason === 'no_named_signal';
  return noSignal && measure.author_login !== null && measure.author_type !== null ? 'not_agent_signal' : 'unknown';
}
