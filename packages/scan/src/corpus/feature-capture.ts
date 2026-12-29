/**
 * Captures timestamped GitHub evidence for merge-time features (HOK-3023).
 * Output holds raw titles, bodies and commit messages, so it stays in the local
 * cache and is never published. Batches are saved as they finish, so an
 * interrupted run resumes.
 *
 * GraphQL cost counts every possible nested connection, so commit fields here are
 * deliberately not connections: `authors` or `parents` under `commits(first:100)`
 * would cost about 25 times as much.
 *
 * Timeline events (labels, renames, dismissals) are captured separately. GitHub
 * caps the timeline nodes one query returns, about 310 across all aliases, and
 * past the cap it drops nodes while still reporting `hasNextPage: false`. Found
 * by the HOK-3023 spot check: a 25-PR batch returned 0 of one PR's 34 label
 * events. The timeline step splits any batch whose total nears the cap.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { GraphqlRunner } from './enumerate.js';
import { bodyAt, CI_FAILED_STATES, type CiEvidence, type PrEvidence } from './features.js';

export const EVIDENCE_BATCH_SIZE = 25;

/**
 * The corpus default for the earliest merge whose CI is captured. The cohort probe found no
 * retained CI before 2025Q4; this leaves a quarter of margin. A run over another repo or window
 * passes its own date (`corpus-features --ci-capture-from`).
 */
export const CI_CAPTURE_FROM = '2025-07-01T00:00:00Z';

export type CaptureKind = 'evidence' | 'ci' | 'timeline';
export type CiDeferralReason = 'retry_exhausted' | 'time_budget_exhausted' | 'rate_limited' | 'incomplete_response' | 'no_permission';

export class CiCaptureDeferred extends Error {
  constructor(readonly reason: CiDeferralReason) {
    super(reason);
  }
}

/** Well under the ~310 timeline nodes GitHub returns per query before it silently truncates. */
export const TIMELINE_SPLIT_NODES = 150;

interface PageInfo { hasNextPage: boolean; endCursor: string | null }
interface Connection<T> { pageInfo: PageInfo; nodes: (T | null)[] | null }

const PAGE = 'pageInfo{ hasNextPage endCursor }';
const REVIEWS = `${PAGE} nodes{ id state submittedAt author{ login } }`;
const TIMELINE = `${PAGE} nodes{ __typename
  ... on LabeledEvent{ createdAt label{ name } }
  ... on UnlabeledEvent{ createdAt label{ name } }
  ... on RenamedTitleEvent{ createdAt previousTitle currentTitle }
  ... on ReviewDismissedEvent{ createdAt previousReviewState review{ id } } }`;
const TIMELINE_TYPES = 'itemTypes:[LABELED_EVENT,UNLABELED_EVENT,RENAMED_TITLE_EVENT,REVIEW_DISMISSED_EVENT]';
const EDITS = `${PAGE} nodes{ editedAt diff }`;
const COMMITS = `${PAGE} nodes{ commit{ oid message author{ name email user{ login } } } }`;
const CONTEXTS = `${PAGE} nodes{ __typename ... on CheckRun{ completedAt conclusion } ... on StatusContext{ createdAt state } }`;

const EVIDENCE_FIELDS = `number createdAt mergedAt title body lastEditedAt headRefName
  reviews(first:100){ ${REVIEWS} }
  userContentEdits(first:100){ ${EDITS} }
  commits(first:100){ ${COMMITS} }`;
const TIMELINE_FIELDS = `number timelineItems(first:100,${TIMELINE_TYPES}){ ${TIMELINE} }`;
const CI_FIELDS = `number commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100){ ${CONTEXTS} } } } } }`;

/** One connection's further pages on one PR. */
const FOLLOW_UPS = {
  reviews: { args: '', nodes: REVIEWS },
  userContentEdits: { args: '', nodes: EDITS },
  commits: { args: '', nodes: COMMITS },
} as const;

type PrResponse = Record<string, unknown> & { number: number };
type Repository = Record<string, PrResponse | null>;

function runQuery(graphql: GraphqlRunner, repo: string, fields: string): Repository {
  const [owner, name] = repo.split('/') as [string, string];
  const data = graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name }) as { repository: Repository };
  return data.repository;
}

const TIMELINE_FOLLOW_UP = { timelineItems: { args: `${TIMELINE_TYPES},`, nodes: TIMELINE } } as const;

function drainConnections(pr: PrResponse, repo: string, graphql: GraphqlRunner, followUps: Record<string, { args: string; nodes: string }> = FOLLOW_UPS): void {
  for (const key of Object.keys(followUps)) {
    const connection = pr[key] as Connection<unknown>;
    let info = connection.pageInfo;
    while (info.hasNextPage) {
      const follow = followUps[key]!;
      const page = runQuery(graphql, repo, `pr: pullRequest(number:${pr.number}){ ${key}(${follow.args}first:100,after:${JSON.stringify(info.endCursor)}){ ${follow.nodes} } }`);
      const next = page['pr']?.[key] as Connection<unknown> | undefined;
      if (!next) throw new Error(`PR ${pr.number}: ${key} page disappeared`);
      connection.nodes = [...(connection.nodes ?? []), ...(next.nodes ?? [])];
      info = next.pageInfo;
    }
  }
}

/** Single-PR pages stay below GitHub's cross-PR timeline cap; reject gaps and broken cursors. */
function drainCompleteConnections(pr: PrResponse, repo: string, graphql: GraphqlRunner, followUps: Record<string, { args: string; nodes: string }>): void {
  for (const [key, follow] of Object.entries(followUps)) {
    const first = pr[key] as Connection<unknown> | undefined;
    if (!first) throw new Error('Missing evidence connection');
    let page = first;
    const seen = new Set<string>();
    for (;;) {
      if (!page.pageInfo || typeof page.pageInfo.hasNextPage !== 'boolean' || !Array.isArray(page.nodes) || page.nodes.some((node) => node === null)) throw new Error('Incomplete evidence page');
      if (!page.pageInfo.hasNextPage) break;
      const cursor = page.pageInfo.endCursor;
      if (!cursor || seen.has(cursor)) throw new Error('Invalid evidence cursor');
      seen.add(cursor);
      const result = runQuery(graphql, repo, `pr: pullRequest(number:${pr.number}){ ${key}(${follow.args}first:100,after:${JSON.stringify(cursor)}){ ${follow.nodes} } }`);
      const next = result['pr']?.[key] as Connection<unknown> | undefined;
      if (!next || !Array.isArray(next.nodes)) throw new Error('Missing evidence page');
      first.nodes = [...(first.nodes ?? []), ...next.nodes];
      page = next;
    }
  }
}

interface RawReview { id: string; state: string; submittedAt: string | null; author: { login: string } | null }
type RawTimeline = { __typename: string; createdAt: string; label?: { name: string } | null; previousTitle?: string; currentTitle?: string; previousReviewState?: string | null; review?: { id: string } | null };
interface RawEdit { editedAt: string; diff: string | null }
interface RawCommit { commit: { oid: string; message: string; author: { name: string | null; email: string | null; user: { login: string } | null } | null } }

const present = <T>(connection: unknown): T[] => ((connection as Connection<T>).nodes ?? []).filter((node): node is NonNullable<typeof node> => node !== null);

/** Timeline events for one PR, from the separate timeline capture. */
export type TimelineEvidence = Pick<PrEvidence, 'pr_number' | 'dismissals' | 'label_events' | 'renames'>;

export function normalizeTimeline(pr: PrResponse): TimelineEvidence {
  const timeline = present<RawTimeline>(pr['timelineItems']);
  return {
    pr_number: pr.number,
    dismissals: timeline.filter((event) => event.__typename === 'ReviewDismissedEvent').map((event) => ({ at: event.createdAt, previous_state: event.previousReviewState ?? null, review_id: event.review?.id ?? null })),
    label_events: timeline.filter((event) => event.__typename === 'LabeledEvent' || event.__typename === 'UnlabeledEvent').map((event) => ({ at: event.createdAt, action: event.__typename === 'LabeledEvent' ? 'added' as const : 'removed' as const, label: event.label?.name ?? null })),
    renames: timeline.filter((event) => event.__typename === 'RenamedTitleEvent').map((event) => ({ at: event.createdAt, from: event.previousTitle ?? '', to: event.currentTitle ?? '' })),
  };
}

/** Everything but the timeline events, which `mergeTimeline` adds from the timeline capture. */
export function normalizeEvidence(pr: PrResponse): PrEvidence {
  return {
    pr_number: pr.number,
    created_at: pr['createdAt'] as string,
    merged_at: (pr['mergedAt'] as string | null) ?? null,
    title: pr['title'] as string,
    body: (pr['body'] as string | null) ?? null,
    ...(pr['lastEditedAt'] === null || typeof pr['lastEditedAt'] === 'string' ? { last_edited_at: pr['lastEditedAt'] } : {}),
    head_ref: (pr['headRefName'] as string | null) ?? null,
    reviews: present<RawReview>(pr['reviews']).map((review) => ({ id: review.id, state: review.state, submitted_at: review.submittedAt, author: review.author?.login ?? null })),
    dismissals: [],
    label_events: [],
    renames: [],
    body_edits: present<RawEdit>(pr['userContentEdits']).map((edit) => ({ at: edit.editedAt, body: edit.diff })),
    commits: present<RawCommit>(pr['commits']).map(({ commit }) => ({ oid: commit.oid, message: commit.message, author_name: commit.author?.name ?? null, author_email: commit.author?.email ?? null, author_login: commit.author?.user?.login ?? null })),
  };
}

type RawContext = { __typename: string; completedAt?: string | null; conclusion?: string | null; createdAt?: string | null; state?: string | null };

export function normalizeCi(pr: PrResponse): CiEvidence | null {
  const head = (pr['commits'] as { nodes: ({ commit: { statusCheckRollup: { contexts: unknown } | null } } | null)[] | null }).nodes?.[0];
  const rollup = head?.commit.statusCheckRollup;
  if (!rollup) return null;
  return {
    pr_number: pr.number,
    contexts: present<RawContext>(rollup.contexts).map((context) => ({
      at: context.completedAt ?? context.createdAt ?? null,
      failed: CI_FAILED_STATES.includes(context.conclusion ?? context.state ?? ''),
    })),
  };
}

function ciContexts(pr: PrResponse | null | undefined): Connection<RawContext> | null {
  const commits = pr?.['commits'] as { nodes: { commit: { statusCheckRollup: { contexts: Connection<RawContext> } | null } }[] } | undefined;
  if (!Array.isArray(commits?.nodes)) throw new CiCaptureDeferred('incomplete_response');
  const rollup = commits.nodes[0]?.commit?.statusCheckRollup;
  if (rollup === null || commits.nodes.length === 0) return null;
  if (!rollup?.contexts) throw new CiCaptureDeferred('incomplete_response');
  return rollup.contexts;
}

function drainContexts(pr: PrResponse, repo: string, graphql: GraphqlRunner): void {
  const first = ciContexts(pr);
  if (!first) return;
  const seen = new Set<string>();
  let page = first;
  for (;;) {
    if (!Array.isArray(page.nodes) || page.nodes.some((node) => node === null) || typeof page.pageInfo?.hasNextPage !== 'boolean') {
      throw new CiCaptureDeferred('incomplete_response');
    }
    if (!page.pageInfo.hasNextPage) return;
    const cursor = page.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) throw new CiCaptureDeferred('incomplete_response');
    seen.add(cursor);
    const next = runQuery(graphql, repo, `pr: pullRequest(number:${pr.number}){ commits(last:1){ nodes{ commit{ statusCheckRollup{ contexts(first:100,after:${JSON.stringify(cursor)}){ ${CONTEXTS} } } } } } }`);
    const contexts = ciContexts(next?.['pr']);
    if (!Array.isArray(contexts?.nodes)) throw new CiCaptureDeferred('incomplete_response');
    first.nodes = [...(first.nodes ?? []), ...contexts.nodes];
    page = contexts;
  }
}

export type CapturedItem<T> = { pr_number: number; value: T | null; error: string | null };

/** Validates and normalizes one PR's strict capture. Throws or returns null when anything is missing. */
function finishStrictEvidence(pr: PrResponse | null | undefined, timeline: PrResponse | null | undefined, number: number, repo: string, graphql: GraphqlRunner): PrEvidence | null {
  if (!pr || !timeline) return null;
  drainCompleteConnections(pr, repo, graphql, FOLLOW_UPS);
  drainCompleteConnections(timeline, repo, graphql, TIMELINE_FOLLOW_UP);
  if (pr.number !== number || timeline.number !== number || typeof pr['title'] !== 'string' || (pr['body'] !== null && typeof pr['body'] !== 'string')) return null;
  if (present<RawTimeline>(timeline['timelineItems']).some((event) => event.__typename === 'RenamedTitleEvent' && (typeof event.previousTitle !== 'string' || typeof event.currentTitle !== 'string'))) return null;
  return { ...normalizeEvidence(pr), ...normalizeTimeline(timeline), history_complete: { title: true, body: true } };
}

/** Capture one PR in memory, without writing raw evidence or upstream errors to disk or diagnostics. */
export function capturePrEvidence(repo: string, number: number, graphql: GraphqlRunner): PrEvidence | null {
  try {
    const pr = runQuery(graphql, repo, `pr: pullRequest(number:${number}){ ${EVIDENCE_FIELDS} }`)['pr'];
    const timeline = runQuery(graphql, repo, `pr: pullRequest(number:${number}){ ${TIMELINE_FIELDS} }`)['pr'];
    return finishStrictEvidence(pr, timeline, number, repo, graphql);
  } catch {
    return null;
  }
}

/**
 * `capturePrEvidence` for several PRs in two queries instead of two per PR.
 * Each PR passes the same checks as a single capture. A batch that fails, or
 * whose timeline nears GitHub's per-query node cap, is split; a PR that still
 * cannot be read in a batch is captured on its own.
 */
export function capturePrEvidenceBatch(repo: string, numbers: readonly number[], graphql: GraphqlRunner): Map<number, PrEvidence | null> {
  const out = new Map<number, PrEvidence | null>();
  if (numbers.length === 0) return out;
  if (numbers.length === 1) return out.set(numbers[0]!, capturePrEvidence(repo, numbers[0]!, graphql));
  const split = () => {
    const middle = numbers.length >>> 1;
    return new Map([...capturePrEvidenceBatch(repo, numbers.slice(0, middle), graphql), ...capturePrEvidenceBatch(repo, numbers.slice(middle), graphql)]);
  };
  let prs: Repository;
  let timelines: Repository;
  try {
    prs = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${EVIDENCE_FIELDS} }`).join('\n'));
    timelines = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${TIMELINE_FIELDS} }`).join('\n'));
    const nodes = numbers.reduce((sum, number) => sum + (((timelines[`pr${number}`]?.['timelineItems'] as Connection<unknown> | undefined)?.nodes ?? []).length), 0);
    if (nodes >= TIMELINE_SPLIT_NODES) return split();
  } catch {
    return split();
  }
  for (const number of numbers) {
    let value: PrEvidence | null;
    try { value = finishStrictEvidence(prs[`pr${number}`], timelines[`pr${number}`], number, repo, graphql); }
    catch { value = null; }
    // The single capture decides: a PR a batch could not read may still be readable alone.
    out.set(number, value ?? capturePrEvidence(repo, number, graphql));
  }
  return out;
}

/** Capture CI from an immutable commit, never the PR's mutable current head. */
export function captureCommitCi(repo: string, number: number, sha: string, graphql: GraphqlRunner): CiEvidence | null {
  if (!/^[0-9a-f]{40}$/i.test(sha)) throw new TypeError('Invalid commit SHA');
  const contexts: CiEvidence['contexts'] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const after = cursor === null ? '' : `,after:${JSON.stringify(cursor)}`;
    const result = runQuery(graphql, repo, `commit: object(oid:${JSON.stringify(sha)}){ ... on Commit { statusCheckRollup { contexts(first:100${after}){ ${CONTEXTS} } } } }`);
    const commit = result['commit'] as unknown as { statusCheckRollup?: { contexts: Connection<RawContext> } | null } | null;
    const connection = commit?.statusCheckRollup?.contexts;
    if (!connection) return null;
    for (const context of (connection.nodes ?? []).filter((node): node is RawContext => node !== null)) {
      contexts.push({ at: context.completedAt ?? context.createdAt ?? null, failed: CI_FAILED_STATES.includes(context.conclusion ?? context.state ?? '') });
    }
    cursor = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
    if (connection.pageInfo.hasNextPage && cursor === null) throw new Error('CI pagination cursor unavailable');
    if (cursor !== null && seen.has(cursor)) throw new Error('CI pagination cursor repeated');
    if (cursor !== null) seen.add(cursor);
  } while (cursor !== null);
  return { pr_number: number, contexts };
}

/**
 * `captureCommitCi` for several commits in one query. Only complete answers
 * are returned: a commit that is missing here (more than one page of checks,
 * or a failed query) is the single capture's to answer.
 */
export function captureCommitCiBatch(repo: string, items: readonly { number: number; sha: string }[], graphql: GraphqlRunner): Map<string, CiEvidence | null> {
  const out = new Map<string, CiEvidence | null>();
  const valid = items.filter((item) => /^[0-9a-f]{40}$/i.test(item.sha));
  if (valid.length === 0) return out;
  let result: Repository;
  try {
    result = runQuery(graphql, repo, valid.map((item, index) => `c${index}: object(oid:${JSON.stringify(item.sha)}){ ... on Commit { statusCheckRollup { contexts(first:100){ ${CONTEXTS} } } } }`).join('\n'));
  } catch {
    if (valid.length === 1) return out;
    const middle = valid.length >>> 1;
    return new Map([...captureCommitCiBatch(repo, valid.slice(0, middle), graphql), ...captureCommitCiBatch(repo, valid.slice(middle), graphql)]);
  }
  valid.forEach((item, index) => {
    const commit = result[`c${index}`] as unknown as { statusCheckRollup?: { contexts?: Connection<RawContext> } | null } | null | undefined;
    if (commit === undefined) return;
    const connection = commit?.statusCheckRollup?.contexts;
    if (!connection) { out.set(`${item.number}:${item.sha}`, null); return; }
    if (!connection.pageInfo || connection.pageInfo.hasNextPage !== false) return;
    out.set(`${item.number}:${item.sha}`, {
      pr_number: item.number,
      contexts: (connection.nodes ?? []).filter((node): node is RawContext => node !== null).map((context) => ({ at: context.completedAt ?? context.createdAt ?? null, failed: CI_FAILED_STATES.includes(context.conclusion ?? context.state ?? '') })),
    });
  });
  return out;
}

/** A batch that fails is split, so one oversized PR cannot lose its neighbours. */
function fetchBatch<T>(kind: Exclude<CaptureKind, 'ci'>, repo: string, numbers: readonly number[], graphql: GraphqlRunner, log: (line: string) => void): CapturedItem<T>[] {
  if (kind === 'timeline') return fetchTimeline(repo, numbers, graphql, log) as CapturedItem<T>[];
  try {
    const repository = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${EVIDENCE_FIELDS} }`).join('\n'));
    return numbers.map((number) => {
      const pr = repository[`pr${number}`];
      if (!pr) return { pr_number: number, value: null, error: 'not_found' };
      drainConnections(pr, repo, graphql);
      return { pr_number: number, value: normalizeEvidence(pr) as T, error: null };
    });
  } catch (error) {
    if (numbers.length > 1) {
      const middle = numbers.length >>> 1;
      return [...fetchBatch<T>(kind, repo, numbers.slice(0, middle), graphql, log), ...fetchBatch<T>(kind, repo, numbers.slice(middle), graphql, log)];
    }
    log(`warn: ${repo}: PR ${numbers[0]} ${kind} capture failed: ${(error as Error).message.slice(0, 160)}`);
    return [{ pr_number: numbers[0]!, value: null, error: 'capture_failed' }];
  }
}

/**
 * Timeline events for a batch. A batch whose nodes near GitHub's per-query cap is
 * split, because a truncated answer looks complete; a single PR pages normally.
 */
function fetchTimeline(repo: string, numbers: readonly number[], graphql: GraphqlRunner, log: (line: string) => void): CapturedItem<TimelineEvidence>[] {
  const split = () => {
    const middle = numbers.length >>> 1;
    return [...fetchTimeline(repo, numbers.slice(0, middle), graphql, log), ...fetchTimeline(repo, numbers.slice(middle), graphql, log)];
  };
  let repository: Repository;
  try {
    repository = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${TIMELINE_FIELDS} }`).join('\n'));
  } catch (error) {
    if (numbers.length > 1) return split();
    log(`warn: ${repo}: PR ${numbers[0]} timeline capture failed: ${(error as Error).message.slice(0, 160)}`);
    return [{ pr_number: numbers[0]!, value: null, error: 'capture_failed' }];
  }
  const nodes = numbers.reduce((sum, number) => sum + (((repository[`pr${number}`]?.['timelineItems'] as Connection<unknown> | undefined)?.nodes ?? []).length), 0);
  if (numbers.length > 1 && nodes >= TIMELINE_SPLIT_NODES) return split();
  return numbers.map((number) => {
    const pr = repository[`pr${number}`];
    if (!pr) return { pr_number: number, value: null, error: 'not_found' };
    try {
      drainConnections(pr, repo, graphql, TIMELINE_FOLLOW_UP);
    } catch (error) {
      log(`warn: ${repo}: PR ${number} timeline capture failed: ${(error as Error).message.slice(0, 160)}`);
      return { pr_number: number, value: null, error: 'capture_failed' };
    }
    return { pr_number: number, value: normalizeTimeline(pr), error: null };
  });
}

export const captureDir = (repoDir: string, kind: CaptureKind) => join(repoDir, 'feature-evidence', kind);
const batchPath = (dir: string, numbers: readonly number[]) => join(dir, `${numbers[0]}-${numbers.at(-1)}.json.gz`);

function writeBatch(path: string, items: CapturedItem<unknown>[], now: () => Date): void {
  const scratch = `${path}.${randomUUID()}.partial`;
  writeFileSync(scratch, gzipSync(JSON.stringify({ captured_at: now().toISOString(), items })), { mode: 0o600 });
  renameSync(scratch, path);
}

export function chunkNumbers(numbers: readonly number[]): number[][] {
  const sorted = [...numbers].sort((a, b) => a - b);
  const chunks: number[][] = [];
  for (let i = 0; i < sorted.length; i += EVIDENCE_BATCH_SIZE) chunks.push(sorted.slice(i, i + EVIDENCE_BATCH_SIZE));
  return chunks;
}

function needsBodyProof(value: PrEvidence | TimelineEvidence | null): boolean {
  if (!value || !('body_edits' in value) || !value.merged_at ||
      value.last_edited_at !== undefined || value.body === null) return false;
  const merged = Date.parse(value.merged_at);
  return value.body_edits.every((edit) => Date.parse(edit.at) <= merged) &&
    bodyAt(value, value.merged_at) === null;
}

export function captureRepo(
  kind: Exclude<CaptureKind, 'ci'>,
  repo: string,
  repoDir: string,
  numbers: readonly number[],
  graphql: GraphqlRunner,
  log: (line: string) => void,
  now: () => Date = () => new Date(),
): { batches: number; fetched: number; failed: number } {
  const dir = captureDir(repoDir, kind);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const chunks = chunkNumbers(numbers);
  let fetched = 0;
  let failed = 0;
  chunks.forEach((chunk, index) => {
    const path = batchPath(dir, chunk);
    const cached = readCapturedBatch<PrEvidence | TimelineEvidence>(repoDir, kind, chunk);
    const itemsByNumber = new Map(cached?.items.map((item) => [item.pr_number, item]));
    const pending = chunk.filter((number) => {
      const item = itemsByNumber.get(number);
      return !item || item.error === 'capture_failed' || needsBodyProof(item.value);
    });
    if (!pending.length) return;
    const items = fetchBatch<PrEvidence | TimelineEvidence>(kind, repo, pending, graphql, log);
    failed += items.filter((item) => item.error === 'capture_failed').length;
    fetched += pending.length;
    for (const item of items) {
      // Keep the rest of the original evidence when a proof refresh fails.
      if (item.error === 'capture_failed' && itemsByNumber.get(item.pr_number)?.value) continue;
      itemsByNumber.set(item.pr_number, item);
    }
    writeBatch(path, chunk.map((number) => itemsByNumber.get(number)!), now);
    if (index % 100 === 0) log(`info: ${repo}: ${kind} batch ${index + 1}/${chunks.length}`);
  });
  return { batches: chunks.length, fetched, failed };
}

function fetchCiBatch(repo: string, numbers: readonly number[], graphql: GraphqlRunner): CapturedItem<CiEvidence>[] {
  const repository = runQuery(graphql, repo, numbers.map((number) => `pr${number}: pullRequest(number:${number}){ ${CI_FIELDS} }`).join('\n'));
  return numbers.map((number) => {
    const pr = repository?.[`pr${number}`];
    if (pr === null) return { pr_number: number, value: null, error: 'not_found' };
    if (pr?.number !== number) throw new CiCaptureDeferred('incomplete_response');
    drainContexts(pr, repo, graphql);
    return { pr_number: number, value: normalizeCi(pr), error: null };
  });
}

export function readCiBatches(repoDir: string, numbers: readonly number[]) {
  return chunkNumbers(numbers).map((chunk) => {
    const cached = readCapturedBatch<CiEvidence>(repoDir, 'ci', chunk);
    const completed = new Map(cached?.items
      .filter((item) => chunk.includes(item.pr_number) && (item.error === null || item.error === 'not_found'))
      .map((item) => [item.pr_number, item]));
    return { chunk, completed };
  });
}

export function captureRepoCi(
  repo: string,
  repoDir: string,
  batches: ReturnType<typeof readCiBatches>,
  graphql: GraphqlRunner,
  log: (line: string) => void,
  now: () => Date = () => new Date(),
): { fetched: number; deferred: CiDeferralReason | null } {
  const dir = captureDir(repoDir, 'ci');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let fetched = 0;
  for (const [index, { chunk, completed }] of batches.entries()) {
    const pending = chunk.filter((number) => !completed.has(number));
    if (!pending.length) continue;
    let items: CapturedItem<CiEvidence>[];
    try {
      items = fetchCiBatch(repo, pending, graphql);
    } catch (error) {
      if (error instanceof CiCaptureDeferred) return { fetched, deferred: error.reason };
      throw error;
    }
    // Merge into the existing checkpoint, including successful rows in older partial batches.
    for (const item of items) completed.set(item.pr_number, item);
    writeBatch(batchPath(dir, chunk), chunk.map((number) => completed.get(number)!), now);
    fetched += items.length;
    if (index % 100 === 0) log(`info: ${repo}: ci batch ${index + 1}/${batches.length}`);
  }
  return { fetched, deferred: null };
}

export function readCapturedBatch<T>(repoDir: string, kind: CaptureKind, chunk: readonly number[]): { captured_at: string; items: CapturedItem<T>[] } | null {
  const path = batchPath(captureDir(repoDir, kind), chunk);
  if (!existsSync(path)) return null;
  return JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as { captured_at: string; items: CapturedItem<T>[] };
}
