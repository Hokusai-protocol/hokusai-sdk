/**
 * Batched GitHub reads for a report scan (HOK-3594).
 *
 * A report scan asked GitHub five questions per PR, one request each: the PR,
 * its commits, its cross-references, its evidence history and its CI. On a
 * 2,000-PR window that is hours of requests. The wrappers here answer the same
 * questions from GraphQL queries that cover a batch of PRs each.
 *
 * Batches are a cache in front of the per-PR calls, never a replacement for
 * them: anything a batch cannot answer in full (a failed query, a PR GitHub
 * did not return, a list longer than one page) is asked again per PR. So a
 * scan reports the same PRs with and without batching.
 *
 * Batches load on first use, a chunk at a time, so a scan that stops early
 * has not paid for PRs it never reached. Nothing here is written to disk or
 * to diagnostics: upstream errors can carry PR text.
 */
import type { CiEvidence, PrEvidence } from '../corpus/features.js';
import type { GraphqlRunner } from '../corpus/enumerate.js';
import { EVIDENCE_BATCH_SIZE, captureCommitCi, captureCommitCiBatch, capturePrEvidence, capturePrEvidenceBatch } from '../corpus/feature-capture.js';
import { CROSS_REFERENCE_BATCH, prefetchCrossReferences } from '../corpus/label.js';
import type { CrossReference, SurvivalGitHubClient } from '../survival-labeller.js';
import type { ScanGitHubClient, ScanPullRequest } from './github.js';

/** PRs per pull-request query: each carries a body and up to 100 commit messages. */
export const PULL_BATCH_SIZE = 25;

/** Runs `load` once per chunk of `numbers`, the first time one of its members is asked for. */
function chunked<T>(numbers: readonly number[], size: number, load: (chunk: readonly number[]) => ReadonlyMap<number, T>): (number: number) => T | undefined {
  const unique = [...new Set(numbers)].sort((a, b) => a - b);
  const chunkOf = new Map<number, number[]>();
  for (let i = 0; i < unique.length; i += size) {
    const chunk = unique.slice(i, i + size);
    for (const number of chunk) chunkOf.set(number, chunk);
  }
  const loaded = new Set<number[]>();
  const values = new Map<number, T>();
  return (number) => {
    const chunk = chunkOf.get(number);
    if (chunk && !loaded.has(chunk)) {
      loaded.add(chunk);
      try { for (const [key, value] of load(chunk)) values.set(key, value); }
      catch { /* The per-PR call answers instead. */ }
    }
    return values.get(number);
  };
}

interface RawPull {
  number?: unknown; title?: unknown; body?: unknown; headRefName?: unknown; headRefOid?: unknown; mergedAt?: unknown;
  author?: { login?: unknown; __typename?: unknown } | null;
  labels?: { pageInfo?: { hasNextPage?: unknown }; nodes?: ({ name?: unknown } | null)[] | null } | null;
  commits?: { pageInfo?: { hasNextPage?: unknown }; nodes?: ({ commit?: { message?: unknown } | null } | null)[] | null } | null;
}

const PULL_FIELDS = 'number title body author{ login __typename } headRefName headRefOid mergedAt labels(first:100){ pageInfo{ hasNextPage } nodes{ name } } commits(first:100){ pageInfo{ hasNextPage } nodes{ commit{ message } } }';

/**
 * The REST `pulls/{n}` answer rebuilt from GraphQL. REST names an app account
 * `name[bot]` with type `Bot`; GraphQL returns the bare name and the type
 * separately. Null when any field REST would have carried is absent.
 */
function toScanPull(raw: RawPull | null | undefined, number: number): { pull: ScanPullRequest; commits: string[] | null } | null {
  if (!raw || raw.number !== number || typeof raw.title !== 'string' || (raw.body !== null && typeof raw.body !== 'string')) return null;
  if (typeof raw.headRefName !== 'string' || !raw.headRefName || typeof raw.headRefOid !== 'string' || !raw.headRefOid || (raw.mergedAt !== null && typeof raw.mergedAt !== 'string')) return null;
  // A deleted account is `ghost` over REST and absent here: the per-PR call answers.
  if (!raw.author || typeof raw.author.login !== 'string' || typeof raw.author.__typename !== 'string') return null;
  if (!raw.labels || raw.labels.pageInfo?.hasNextPage !== false || !Array.isArray(raw.labels.nodes)) return null;
  const isBot = raw.author.__typename === 'Bot';
  const pull: ScanPullRequest = {
    number, title: raw.title, body: raw.body || null,
    authorLogin: isBot && !/\[bot\]$/i.test(raw.author.login) ? `${raw.author.login}[bot]` : raw.author.login,
    authorType: raw.author.__typename,
    headRef: raw.headRefName, headSha: raw.headRefOid,
    labels: raw.labels.nodes.flatMap((label) => typeof label?.name === 'string' ? [label.name] : []),
    mergedAt: raw.mergedAt,
  };
  const complete = raw.commits?.pageInfo?.hasNextPage === false && Array.isArray(raw.commits.nodes) && raw.commits.nodes.every((node) => typeof node?.commit?.message === 'string');
  const commits = complete ? raw.commits!.nodes!.flatMap((node) => node!.commit!.message ? [node!.commit!.message as string] : []) : null;
  return { pull, commits };
}

/** A scan client whose PR and commit lookups for `numbers` come from batched queries. */
export function batchedScanGitHubClient(live: ScanGitHubClient, repo: string, numbers: readonly number[]): ScanGitHubClient {
  const graphql = live.graphql;
  if (!graphql || live.offline) return live;
  const [owner, name] = repo.split('/') as [string, string];
  const lookup = chunked(numbers, PULL_BATCH_SIZE, (chunk) => {
    const fields = chunk.map((number) => `pr${number}: pullRequest(number:${number}){ ${PULL_FIELDS} }`).join('\n');
    const data = graphql(`query($owner:String!,$name:String!){ repository(owner:$owner,name:$name){ ${fields} } }`, { owner, name }) as { repository?: Record<string, RawPull | null> } | null;
    const out = new Map<number, { pull: ScanPullRequest; commits: string[] | null }>();
    for (const number of chunk) {
      const found = toScanPull(data?.repository?.[`pr${number}`], number);
      if (found) out.set(number, found);
    }
    return out;
  });
  return {
    ...live,
    async getPullRequest(number) { return lookup(number)?.pull ?? live.getPullRequest(number); },
    async listPullCommits(number) { return lookup(number)?.commits ?? live.listPullCommits(number); },
  };
}

/**
 * A labeller client whose cross-references for `numbers` come from batched
 * queries. The base branch of a referencing PR is dropped, because the per-PR
 * lookup cannot see it and the label must not depend on which path answered.
 */
export function batchedLabellerGitHubClient(live: SurvivalGitHubClient, repo: string, numbers: readonly number[], graphql: GraphqlRunner): SurvivalGitHubClient {
  const lookup = chunked<CrossReference[]>(numbers, CROSS_REFERENCE_BATCH, (chunk) => {
    const found = prefetchCrossReferences(repo, chunk, graphql);
    return new Map([...found].map(([number, refs]) => [number, refs.map((ref) => ({ createdAtEpoch: ref.createdAtEpoch, url: ref.url, sourceAuthorLogin: ref.sourceAuthorLogin ?? null, sourceAuthorType: ref.sourceAuthorType ?? null }))]));
  });
  return { ...live, listCrossReferences: (prNumber) => lookup(prNumber) ?? live.listCrossReferences(prNumber) };
}

/** Evidence and CI captures for `numbers`, batched, with the single captures as the fallback. */
export function batchedEvidenceCapture(repo: string, numbers: readonly number[], graphql: GraphqlRunner): { capture(number: number): PrEvidence | null; captureCi(number: number, sha: string): CiEvidence | null } {
  const unique = [...new Set(numbers)].sort((a, b) => a - b);
  const evidence = chunked<PrEvidence | null>(unique, EVIDENCE_BATCH_SIZE, (chunk) => capturePrEvidenceBatch(repo, chunk, graphql));
  const capture = (number: number): PrEvidence | null => {
    const found = evidence(number);
    return found === undefined ? capturePrEvidence(repo, number, graphql) : found;
  };
  const ci = new Map<string, CiEvidence | null>();
  const asked = new Set<number>();
  return {
    capture,
    captureCi(number, sha) {
      const key = `${number}:${sha}`;
      if (!ci.has(key) && !asked.has(number)) {
        // The scan asks for CI on a PR's last commit, so its neighbours' commits are known ahead.
        const start = unique.indexOf(number);
        const chunk = start < 0 ? [] : unique.slice(start, start + EVIDENCE_BATCH_SIZE).filter((n) => n !== number && !asked.has(n));
        const items = [{ number, sha }, ...chunk.flatMap((n) => { const head = capture(n)?.commits.at(-1)?.oid; return head ? [{ number: n, sha: head }] : []; })];
        for (const item of items) asked.add(item.number);
        for (const [k, value] of captureCommitCiBatch(repo, items, graphql)) ci.set(k, value);
      }
      return ci.has(key) ? ci.get(key)! : captureCommitCi(repo, number, sha, graphql);
    },
  };
}
