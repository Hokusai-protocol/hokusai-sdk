import { describe, expect, it } from 'vitest';
import type { GraphqlRunner } from '../corpus/enumerate.js';
import { captureCommitCi, captureCommitCiBatch, capturePrEvidence, capturePrEvidenceBatch } from '../corpus/feature-capture.js';
import type { ScanGitHubClient } from './github.js';
import { PULL_BATCH_SIZE, batchedEvidenceCapture, batchedLabellerGitHubClient, batchedScanGitHubClient } from './batched-github.js';

const page = (nodes: unknown[], hasNextPage = false, endCursor: string | null = null) => ({ pageInfo: { hasNextPage, endCursor }, nodes });
const aliases = (query: string) => [...query.matchAll(/(\w+): pullRequest\(number:(\d+)\)/g)].map((match) => ({ alias: match[1]!, number: Number(match[2]) }));
const sha = (n: number) => n.toString(16).padStart(40, '0');

const livePull = (number: number) => ({ number, title: 'live', body: null, authorLogin: 'live', authorType: 'User', headRef: 'live', headSha: sha(number), labels: [], mergedAt: '2026-01-02T00:00:00Z' });
const liveClient = (graphql: GraphqlRunner | undefined, calls: string[]): ScanGitHubClient => ({
  ...(graphql ? { graphql } : {}),
  async getRepo() { await Promise.resolve(); return { defaultBranch: 'main', private: false }; },
  async getPullRequest(number) { await Promise.resolve(); calls.push(`pull:${number}`); return livePull(number); },
  async listPullCommits(number) { await Promise.resolve(); calls.push(`commits:${number}`); return ['live commit']; },
  async getCheckConclusion() { await Promise.resolve(); return null; },
});
const rawPull = (number: number, over: Record<string, unknown> = {}) => ({
  number, title: `title ${number}`, body: '', author: { login: 'someone', __typename: 'User' }, headRefName: `branch-${number}`, headRefOid: sha(number), mergedAt: '2026-01-02T00:00:00Z',
  labels: { pageInfo: { hasNextPage: false }, nodes: [{ name: 'bug' }] },
  commits: { pageInfo: { hasNextPage: false }, nodes: [{ commit: { message: `commit ${number}` } }] },
  ...over,
});

describe('batched pull requests', () => {
  it('answers a chunk of PRs from one query, in the shape the per-PR call returns', async () => {
    const queries: string[] = [];
    const calls: string[] = [];
    const numbers = Array.from({ length: PULL_BATCH_SIZE + 1 }, (_, index) => index + 1);
    const client = batchedScanGitHubClient(liveClient((query) => {
      queries.push(query);
      return { repository: Object.fromEntries(aliases(query).map(({ alias, number }) => [alias, rawPull(number, number === 2 ? { author: { login: 'renovate', __typename: 'Bot' } } : {})])) };
    }, calls), 'example/repo', numbers);
    expect(await client.getPullRequest(1)).toEqual({ number: 1, title: 'title 1', body: null, authorLogin: 'someone', authorType: 'User', headRef: 'branch-1', headSha: sha(1), labels: ['bug'], mergedAt: '2026-01-02T00:00:00Z' });
    expect(await client.listPullCommits(1)).toEqual(['commit 1']);
    // REST names an app account `name[bot]`.
    expect(await client.getPullRequest(2)).toMatchObject({ authorLogin: 'renovate[bot]', authorType: 'Bot' });
    expect(queries).toHaveLength(1);
    await client.getPullRequest(PULL_BATCH_SIZE + 1);
    expect(queries).toHaveLength(2);
    expect(calls).toEqual([]);
  });

  it('asks per PR for anything a batch cannot answer in full', async () => {
    const calls: string[] = [];
    const client = batchedScanGitHubClient(liveClient((query) => ({ repository: Object.fromEntries(aliases(query).map(({ alias, number }) => [alias,
      number === 1 ? null
        : number === 2 ? rawPull(2, { author: null })
          : number === 3 ? rawPull(3, { commits: { pageInfo: { hasNextPage: true }, nodes: [] } })
            : rawPull(number, { labels: { pageInfo: { hasNextPage: true }, nodes: [] } })])) }), calls), 'example/repo', [1, 2, 3, 4]);
    expect((await client.getPullRequest(1))?.title).toBe('live');
    expect((await client.getPullRequest(2))?.title).toBe('live');
    expect((await client.getPullRequest(3))?.title).toBe('title 3');
    expect(await client.listPullCommits(3)).toEqual(['live commit']);
    expect((await client.getPullRequest(4))?.title).toBe('live');
    expect(calls).toEqual(['pull:1', 'pull:2', 'commits:3', 'pull:4']);
  });

  it('answers a PR closed without merging, with no merge time, instead of asking per PR', async () => {
    const calls: string[] = [];
    const client = batchedScanGitHubClient(liveClient((query) => ({ repository: Object.fromEntries(aliases(query).map(({ alias, number }) => [alias, rawPull(number, { mergedAt: null })])) }), calls), 'example/repo', [1]);
    expect(await client.getPullRequest(1)).toMatchObject({ title: 'title 1', mergedAt: null });
    expect(calls).toEqual([]);
  });

  it('falls back to the per-PR calls when the batch query fails, without surfacing its error', async () => {
    const calls: string[] = [];
    let queries = 0;
    const client = batchedScanGitHubClient(liveClient(() => { queries++; throw new Error('PRIVATE_TITLE'); }, calls), 'example/repo', [1, 2]);
    expect((await client.getPullRequest(1))?.title).toBe('live');
    expect((await client.getPullRequest(2))?.title).toBe('live');
    expect(queries).toBe(1);
    expect(calls).toEqual(['pull:1', 'pull:2']);
  });

  it('leaves a client without GraphQL, or an offline one, as it is', () => {
    const plain = liveClient(undefined, []);
    expect(batchedScanGitHubClient(plain, 'example/repo', [1])).toBe(plain);
    const offline = { ...liveClient(() => ({}), []), offline: true };
    expect(batchedScanGitHubClient(offline, 'example/repo', [1])).toBe(offline);
  });
});

describe('batched cross-references', () => {
  const live = { getPrMetadata: () => null, listCrossReferences: () => [{ createdAtEpoch: 1, url: 'live' }] };
  it('answers from one query and drops the base branch the per-PR lookup cannot see', () => {
    let queries = 0;
    const client = batchedLabellerGitHubClient(live, 'example/repo', [1, 2], (query) => {
      queries++;
      return { repository: Object.fromEntries(aliases(query).map(({ alias, number }) => [alias, { timelineItems: { nodes: number === 1 ? [{ createdAt: '2026-01-03T00:00:00Z', source: { url: 'https://github.com/example/repo/pull/9', baseRefName: 'release', author: { login: 'dev', __typename: 'User' } } }] : [] } }])) };
    });
    expect(client.listCrossReferences(1)).toEqual([{ createdAtEpoch: 1767398400, url: 'https://github.com/example/repo/pull/9', sourceAuthorLogin: 'dev', sourceAuthorType: 'User' }]);
    expect(client.listCrossReferences(2)).toEqual([]);
    expect(queries).toBe(1);
  });
  it('falls back to the per-PR lookup when the batch query fails or the PR was not in the batch', () => {
    const failing = batchedLabellerGitHubClient(live, 'example/repo', [1], () => { throw new Error('PRIVATE_TITLE'); });
    expect(failing.listCrossReferences(1)).toEqual([{ createdAtEpoch: 1, url: 'live' }]);
    const other = batchedLabellerGitHubClient(live, 'example/repo', [1], () => ({ repository: {} }));
    expect(other.listCrossReferences(7)).toEqual([{ createdAtEpoch: 1, url: 'live' }]);
  });
});

describe('batched evidence', () => {
  const evidencePr = (number: number, over: Record<string, unknown> = {}) => ({
    number, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-02T00:00:00Z', title: `t${number}`, body: 'b', headRefName: 'x',
    reviews: page([]), userContentEdits: page([]), timelineItems: page([{ __typename: 'LabeledEvent', createdAt: '2026-01-01T01:00:00Z', label: { name: `l${number}` } }]),
    commits: page([{ commit: { oid: sha(number), message: 'm', author: null } }]),
    ...over,
  });
  const contexts = (failed: boolean, hasNextPage = false) => ({ statusCheckRollup: { contexts: page([{ __typename: 'CheckRun', completedAt: '2026-01-01T02:00:00Z', conclusion: failed ? 'FAILURE' : 'SUCCESS' }], hasNextPage, hasNextPage ? 'next' : null) } });
  const graphql = (log: string[], over: (number: number) => Record<string, unknown> = () => ({})): GraphqlRunner => (query) => {
    log.push(query);
    const commits = [...query.matchAll(/(\w+): object\(oid:"([0-9a-f]{40})"\)/g)];
    if (commits.length) {
      if (query.includes('after:')) return { repository: { commit: contexts(true) } };
      return { repository: Object.fromEntries(commits.map((match) => [match[1]!, parseInt(match[2]!, 16) === 3 ? contexts(false, true) : parseInt(match[2]!, 16) === 4 ? null : contexts(parseInt(match[2]!, 16) === 2)])) };
    }
    return { repository: Object.fromEntries(aliases(query).map(({ alias, number }) => [alias, evidencePr(number, over(number))])) };
  };

  it('captures a batch in two queries and matches the single capture for each PR', () => {
    const log: string[] = [];
    const batch = capturePrEvidenceBatch('example/repo', [1, 2, 3], graphql(log));
    expect(log).toHaveLength(2);
    for (const number of [1, 2, 3]) expect(batch.get(number)).toEqual(capturePrEvidence('example/repo', number, graphql([])));
    expect(batch.get(2)?.history_complete).toEqual({ title: true, body: true });
  });

  it('gives a PR the single capture rejects the same answer, and keeps its neighbours', () => {
    const batch = capturePrEvidenceBatch('example/repo', [1, 2], graphql([], (number) => number === 2 ? { userContentEdits: page([null]) } : {}));
    expect(batch.get(1)?.title).toBe('t1');
    expect(batch.get(2)).toBeNull();
  });

  it('splits a batch that fails until each PR is captured on its own', () => {
    const log: string[] = [];
    const inner = graphql(log);
    const batch = capturePrEvidenceBatch('example/repo', [1, 2, 3], (query, variables) => {
      if (aliases(query).length > 1) throw new Error('PRIVATE_TITLE');
      return inner(query, variables);
    });
    expect([...batch.keys()].sort()).toEqual([1, 2, 3]);
    expect(batch.get(3)?.title).toBe('t3');
  });

  it('reads CI for several commits at once and leaves incomplete answers to the single capture', () => {
    const log: string[] = [];
    const items = [1, 2, 3, 4].map((number) => ({ number, sha: sha(number) }));
    const batch = captureCommitCiBatch('example/repo', items, graphql(log));
    expect(log).toHaveLength(1);
    expect(batch.get(`1:${sha(1)}`)).toEqual(captureCommitCi('example/repo', 1, sha(1), graphql([])));
    expect(batch.get(`2:${sha(2)}`)?.contexts[0]?.failed).toBe(true);
    // More than one page of checks: not answered here.
    expect(batch.has(`3:${sha(3)}`)).toBe(false);
    // A commit GitHub does not have has no CI, as in the single capture.
    expect(batch.get(`4:${sha(4)}`)).toBeNull();
    expect(captureCommitCi('example/repo', 4, sha(4), graphql([]))).toBeNull();
  });

  it('serves the scan from batches and pages a long CI list per commit', () => {
    const log: string[] = [];
    const capture = batchedEvidenceCapture('example/repo', [1, 2, 3], graphql(log));
    expect(capture.capture(2)?.title).toBe('t2');
    expect(capture.capture(1)?.title).toBe('t1');
    expect(log).toHaveLength(2);
    expect(capture.captureCi(1, sha(1))?.contexts).toHaveLength(1);
    expect(capture.captureCi(2, sha(2))?.contexts[0]?.failed).toBe(true);
    expect(log).toHaveLength(3);
    // Two pages: the single capture reads both.
    expect(capture.captureCi(3, sha(3))?.contexts).toHaveLength(2);
    expect(log).toHaveLength(5);
  });
});
