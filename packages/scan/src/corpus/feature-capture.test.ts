import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GraphqlRunner } from './enumerate.js';
import { createGhGraphql } from './cli.js';
import { TIMELINE_SPLIT_NODES, captureCommitCi, capturePrEvidence, captureRepo, captureRepoCi, chunkNumbers, normalizeCi, normalizeEvidence, normalizeTimeline, readCapturedBatch, readCiBatches, type TimelineEvidence } from './feature-capture.js';
import { bodyAt, type PrEvidence } from './features.js';

const page = (nodes: unknown[], hasNextPage = false, endCursor: string | null = null) => ({ pageInfo: { hasNextPage, endCursor }, nodes });
const BEFORE_CI = '2026-01-01T01:00:00Z';
const AFTER_CI = '2026-01-03T01:00:00Z';
const apiPr = (number: number, over: Record<string, unknown> = {}) => ({
  number, createdAt: '2026-01-01T00:00:00Z', mergedAt: '2026-01-02T00:00:00Z', title: 't', body: 'b', headRefName: 'x',
  reviews: page([]), timelineItems: page([]), userContentEdits: page([]), commits: page([]),
  ...over,
});

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});
const tempDir = (): string => {
  dir = mkdtempSync(join(tmpdir(), 'hok-3023-capture-'));
  return dir;
};

const fromBatch = (query: string) => [...query.matchAll(/pr(\d+): pullRequest\(number:\d+\)/g)].map((match) => Number(match[1]));

describe('in-memory capture', () => {
  it('joins separately captured timeline events and returns no partial evidence on failure', () => {
    const graphql: GraphqlRunner = () => ({ repository: { pr: apiPr(1, {
      timelineItems: page([{ __typename: 'LabeledEvent', createdAt: '2026-01-01T01:00:00Z', label: { name: 'bug' } }]),
    }) } });
    expect(capturePrEvidence('example/repo', 1, graphql)?.label_events).toEqual([
      { at: '2026-01-01T01:00:00Z', action: 'added', label: 'bug' },
    ]);
    expect(capturePrEvidence('example/repo', 1, graphql)?.history_complete).toEqual({ title: true, body: true });
    let calls = 0;
    expect(capturePrEvidence('example/repo', 1, (query, variables) => {
      if (++calls === 2) throw new Error('private upstream detail');
      return graphql(query, variables);
    })).toBeNull();
  });

  it('rejects missing nodes and repeated pagination cursors', () => {
    expect(capturePrEvidence('example/repo', 1, () => ({ repository: { pr: apiPr(1, { userContentEdits: page([null]) }) } }))).toBeNull();
    expect(capturePrEvidence('example/repo', 1, () => ({ repository: { pr: apiPr(1, { userContentEdits: page([], true, 'same') }) } }))).toBeNull();
    expect(capturePrEvidence('example/repo', 1, () => ({ repository: { pr: apiPr(1, { body: undefined }) } }))).toBeNull();
  });

  it('marks history complete only after the last edit and timeline pages', () => {
    const graphql: GraphqlRunner = (query) => {
      if (query.includes('userContentEdits(first:100,after:')) return { repository: { pr: { userContentEdits: page([{ editedAt: '2026-01-02T01:00:00Z', diff: 'later' }]) } } };
      if (query.includes('timelineItems(itemTypes:') && query.includes('after:')) return { repository: { pr: { timelineItems: page([]) } } };
      return { repository: { pr: apiPr(1, { userContentEdits: page([], true, 'edit-next'), timelineItems: page([], true, 'timeline-next') }) } };
    };
    const captured = capturePrEvidence('example/repo', 1, graphql);
    expect(captured?.history_complete).toEqual({ title: true, body: true });
    expect(captured?.body_edits).toEqual([{ at: '2026-01-02T01:00:00Z', body: 'later' }]);
  });
});

describe('normalizeTimeline', () => {
  it('separates timeline events by type', () => {
    const evidence = normalizeTimeline(apiPr(1, {
      timelineItems: page([
        { __typename: 'LabeledEvent', createdAt: 'a', label: { name: 'bug' } },
        { __typename: 'UnlabeledEvent', createdAt: 'b', label: { name: 'bug' } },
        { __typename: 'RenamedTitleEvent', createdAt: 'c', previousTitle: 'p', currentTitle: 'q' },
        { __typename: 'ReviewDismissedEvent', createdAt: 'd', previousReviewState: 'APPROVED', review: { id: 'r' } },
      ]),
    }));
    expect(evidence.label_events.map((event) => event.action)).toEqual(['added', 'removed']);
    expect(evidence.renames).toEqual([{ at: 'c', from: 'p', to: 'q' }]);
    expect(evidence.dismissals).toEqual([{ at: 'd', previous_state: 'APPROVED', review_id: 'r' }]);
  });

  it('is never read from the evidence batch, whose timeline GitHub may have truncated', () => {
    const evidence = normalizeEvidence(apiPr(1, { timelineItems: page([{ __typename: 'LabeledEvent', createdAt: 'a', label: { name: 'bug' } }]) }));
    expect([evidence.label_events, evidence.renames, evidence.dismissals]).toEqual([[], [], []]);
  });
});

describe('timeline capture', () => {
  // GitHub's behaviour, reproduced: past ~310 timeline nodes in one query it drops
  // the rest and still reports hasNextPage: false.
  const CAP = 310;
  const events = (number: number) => Array.from({ length: number % 3 === 0 ? 60 : 5 }, (_, i) => ({ __typename: 'LabeledEvent', createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`, label: { name: `l${i}` } }));
  const capped: GraphqlRunner = (query) => {
    let budget = CAP;
    return {
      repository: Object.fromEntries(fromBatch(query).map((number) => {
        const nodes = events(number).slice(0, Math.max(0, budget));
        budget -= nodes.length;
        return [`pr${number}`, { number, timelineItems: page(nodes) }];
      })),
    };
  };

  it('splits a batch near the cap, so no PR comes back short', () => {
    const numbers = Array.from({ length: 25 }, (_, i) => i + 1);
    const repoDir = tempDir();
    captureRepo('timeline', 'org/repo', repoDir, numbers, capped, () => {});
    const items = readCapturedBatch<TimelineEvidence>(repoDir, 'timeline', numbers)!.items;
    expect(items.map((item) => item.value!.label_events.length)).toEqual(numbers.map((number) => events(number).length));
    expect(numbers.reduce((sum, number) => sum + events(number).length, 0)).toBeGreaterThan(CAP);
    expect(TIMELINE_SPLIT_NODES).toBeLessThan(CAP / 2);
  });
});

describe('normalizeCi', () => {
  it('captures paginated CI against the pinned commit', () => {
    const sha = 'a'.repeat(40);
    const queries: string[] = [];
    const ci = captureCommitCi('example/repo', 1, sha, (query) => {
      queries.push(query);
      const second = query.includes('after:');
      return { repository: { commit: { statusCheckRollup: { contexts: second
        ? page([{ completedAt: AFTER_CI, conclusion: 'FAILURE' }])
        : page([{ completedAt: BEFORE_CI, conclusion: 'SUCCESS' }], true, 'next') } } } };
    });
    expect(queries).toHaveLength(2);
    expect(queries.every((query) => query.includes(sha))).toBe(true);
    expect(ci?.contexts).toEqual([{ at: BEFORE_CI, failed: false }, { at: AFTER_CI, failed: true }]);
    expect(() => captureCommitCi('example/repo', 1, 'HEAD', () => ({}))).toThrow();
  });
  it('uses the finish time and counts failures, not cancellations', () => {
    const ci = normalizeCi({ number: 1, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: page([
      { __typename: 'CheckRun', completedAt: 'x', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', completedAt: 'y', conclusion: 'CANCELLED' },
      { __typename: 'StatusContext', createdAt: 'z', state: 'ERROR' },
    ]) } } }] } });
    expect(ci?.contexts).toEqual([{ at: 'x', failed: true }, { at: 'y', failed: false }, { at: 'z', failed: true }]);
  });

  it('returns null when GitHub retains no rollup', () => {
    expect(normalizeCi({ number: 1, commits: { nodes: [{ commit: { statusCheckRollup: null } }] } })).toBeNull();
  });
});

describe('captureRepo', () => {
  it('resumes: a finished batch is never fetched again', () => {
    const graphql: GraphqlRunner = (query) => ({ repository: Object.fromEntries(fromBatch(query).map((number) => [`pr${number}`, apiPr(number)])) });
    let calls = 0;
    const counted: GraphqlRunner = (query, variables) => { calls++; return graphql(query, variables); };
    const repoDir = tempDir();
    captureRepo('evidence', 'org/repo', repoDir, [1, 2, 3], counted, () => {});
    expect(calls).toBe(1);
    captureRepo('evidence', 'org/repo', repoDir, [1, 2, 3], counted, () => {});
    expect(calls).toBe(1);
  });

  it('refreshes only legacy PRs with recoverable missing merge-time bodies', () => {
    const repoDir = tempDir();
    const edit = '2026-01-01T01:00:00Z';
    const missing = apiPr(2, { userContentEdits: page([{ editedAt: edit, diff: null }]) });
    captureRepo('evidence', 'org/repo', repoDir, [1, 2], () => ({
      repository: { pr1: apiPr(1), pr2: missing },
    }), () => {});
    const old = readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1, 2])!.items[1];
    expect(captureRepo('evidence', 'org/repo', repoDir, [1, 2], () => { throw new Error('offline'); }, () => {}).failed).toBe(1);
    expect(readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1, 2])!.items[1]).toEqual(old);
    const graphql = vi.fn<GraphqlRunner>((query) => {
      expect(fromBatch(query)).toEqual([2]);
      expect(query).toContain('lastEditedAt');
      return { repository: { pr2: { ...missing, lastEditedAt: edit } } };
    });
    expect(captureRepo('evidence', 'org/repo', repoDir, [1, 2], graphql, () => {}).fetched).toBe(1);
    const repaired = readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1, 2])!.items[1]!.value!;
    expect(repaired.last_edited_at).toBe(edit);
    expect(captureRepo('evidence', 'org/repo', repoDir, [1, 2], graphql, () => {}).fetched).toBe(0);
    expect(graphql).toHaveBeenCalledTimes(1);
  });

  it('follows every page of a truncated connection', () => {
    const graphql: GraphqlRunner = (query) => {
      if (query.includes('after:')) return { repository: { pr: { reviews: page([{ id: 'r2', state: 'APPROVED', submittedAt: 'b', author: null }]) } } };
      return { repository: { pr1: apiPr(1, { reviews: page([{ id: 'r1', state: 'APPROVED', submittedAt: 'a', author: null }], true, 'CUR') }) } };
    };
    const repoDir = tempDir();
    captureRepo('evidence', 'org/repo', repoDir, [1], graphql, () => {});
    const items = readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1])!.items;
    expect(items[0]!.value!.reviews.map((review) => review.id)).toEqual(['r1', 'r2']);
  });

  it('splits a failing batch so one PR cannot lose its neighbours', () => {
    const graphql: GraphqlRunner = (query) => {
      const numbers = fromBatch(query);
      if (numbers.includes(2)) throw new Error('HTTP 502');
      return { repository: Object.fromEntries(numbers.map((number) => [`pr${number}`, apiPr(number)])) };
    };
    const repoDir = tempDir();
    const result = captureRepo('evidence', 'org/repo', repoDir, [1, 2, 3], graphql, () => {});
    expect(result.failed).toBe(1);
    const items = readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1, 2, 3])!.items;
    expect(items.map((item) => item.error)).toEqual([null, 'capture_failed', null]);
    expect(captureRepo('evidence', 'org/repo', repoDir, [1, 2, 3], graphql, () => {})).toMatchObject({ fetched: 1, failed: 1 });
  });

  it('records a deleted PR without failing the batch', () => {
    const graphql: GraphqlRunner = () => ({ repository: { pr1: null } });
    const repoDir = tempDir();
    expect(captureRepo('evidence', 'org/repo', repoDir, [1], graphql, () => {}).failed).toBe(0);
    expect(readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1])!.items[0]!.error).toBe('not_found');
  });

  it('chunks the same numbers the same way, whatever their order', () => {
    const numbers = Array.from({ length: 60 }, (_, index) => index + 1);
    expect(chunkNumbers([...numbers].reverse())).toEqual(chunkNumbers(numbers));
  });
});

describe('optional CI checkpoints', () => {
  const ok = (query: string) => ({
    data: { repository: Object.fromEntries(fromBatch(query).map((number) => [`pr${number}`, apiPr(number, {
      commits: page([{ commit: { statusCheckRollup: { contexts: page([{ __typename: 'CheckRun', completedAt: BEFORE_CI, conclusion: 'FAILURE' }]) } } }]),
    })])) },
  });
  const success = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: '', exitCode: 0, failed: false });

  it('bounds transient retries, preserves the finished batch, and resumes only unfinished batches', () => {
    const repoDir = tempDir();
    const numbers = Array.from({ length: 51 }, (_, i) => i + 1);
    const report = () => readCiBatches(repoDir, numbers);
    const run = vi.fn((_file: string, args: readonly string[]) => {
      const query = args[3]!;
      if (fromBatch(query).includes(26)) {
        return { stdout: '', stderr: 'HTTP 504', exitCode: 1, failed: false };
      }
      return success(ok(query));
    });
    const sleep = vi.fn();
    const bounded = createGhGraphql(sleep, () => {}, performance.now() + 60_000, run);
    expect(captureRepoCi('org/repo', repoDir, report(), bounded, () => {})).toEqual({ fetched: 25, deferred: 'retry_exhausted' });
    expect(run.mock.calls.map(([, args]) => fromBatch(args[3]!)[0])).toEqual([1, 26, 26, 26]);
    expect(sleep.mock.calls).toEqual([[1000], [2000]]);
    const first = join(repoDir, 'feature-evidence', 'ci', '1-25.json.gz');
    const checkpoint = readFileSync(first);
    expect(report().map((batch) => batch.completed.size)).toEqual([25, 0, 0]);
    const resumed = vi.fn<GraphqlRunner>((query) => ok(query).data);
    expect(captureRepoCi('org/repo', repoDir, report(), resumed, () => {})).toEqual({ fetched: 26, deferred: null });
    expect(resumed.mock.calls.map(([query]) => fromBatch(query)[0])).toEqual([26, 51]);
    expect(readFileSync(first)).toEqual(checkpoint);
    expect(report().map((batch) => batch.completed.size)).toEqual([25, 25, 1]);
  });

  it('caps the child process timeout and does not wait past the capture budget', () => {
    const run = vi.fn(() => ({ stdout: '', stderr: '', exitCode: -1, failed: false, timedOut: true as const }));
    const sleep = vi.fn();
    const bounded = createGhGraphql(sleep, () => {}, performance.now() + 500, run);
    expect(() => bounded('query', {})).toThrow('time_budget_exhausted');
    expect(run).toHaveBeenCalledExactlyOnceWith('gh', expect.any(Array), expect.objectContaining({ timeout: expect.any(Number), killSignal: 'SIGKILL' }));
    expect(sleep).not.toHaveBeenCalled();
  });

  it('reads a private PR whose description edits GitHub hides, but no other refusal', () => {
    const answer = (field: string) => createGhGraphql(() => {}, () => {}, undefined, () => ({
      stdout: JSON.stringify({ data: { repository: { pr1: apiPr(1, { lastEditedAt: '2026-01-01T06:00:00Z', [field]: page([null]) }) } }, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration', path: ['repository', 'pr1', field, 'nodes', 0] }] }),
      stderr: 'gh: Resource not accessible by integration', exitCode: 1, failed: true,
    }));
    const repoDir = tempDir();
    expect(captureRepo('evidence', 'org/repo', repoDir, [1], answer('userContentEdits'), () => {})).toMatchObject({ failed: 0 });
    const value = readCapturedBatch<PrEvidence>(repoDir, 'evidence', [1])!.items[0]!.value!;
    expect(value.body_edits).toEqual([]);
    expect(bodyAt(value, '2026-01-02T00:00:00Z')).toBe('b');
    expect(bodyAt(value, '2026-01-01T03:00:00Z')).toBeNull();
    expect(captureRepo('evidence', 'org/repo', tempDir(), [1], answer('reviews'), () => {})).toMatchObject({ failed: 1 });
  });

  it('goes on without CI when the token may not read it, and only then', () => {
    const answer = (message: string) => createGhGraphql(() => {}, () => {}, performance.now() + 60_000, () => ({
      stdout: JSON.stringify({ data: { repository: { pr1: null } }, errors: [{ type: 'FORBIDDEN', message }] }), stderr: `gh: ${message}`, exitCode: 1, failed: true,
    }));
    const capture = (message: string) => { const repoDir = tempDir(); return captureRepoCi('org/repo', repoDir, readCiBatches(repoDir, [1]), answer(message), () => {}); };
    expect(capture('Resource not accessible by integration')).toEqual({ fetched: 0, deferred: 'no_permission' });
    expect(() => capture('Something else')).toThrow('GitHub CI request failed');
  });

  it('leaves CI unknown when a page disappears instead of retaining a partial count', () => {
    const repoDir = tempDir();
    const batches = readCiBatches(repoDir, [1]);
    const graphql: GraphqlRunner = (query) => ({
      repository: query.includes('after:') ? { pr: null } : { pr1: apiPr(1, {
        commits: page([{ commit: { statusCheckRollup: { contexts: page([], true, 'next') } } }]),
      }) },
    });
    expect(captureRepoCi('org/repo', repoDir, batches, graphql, () => {})).toEqual({ fetched: 0, deferred: 'incomplete_response' });
    expect(readCapturedBatch(repoDir, 'ci', [1])).toBeNull();
  });
});
