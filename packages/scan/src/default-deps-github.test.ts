import { describe, expect, it } from 'vitest';
import {
  createDefaultScanGitHubClient,
  withGatewayRetry,
  withRateLimitWait,
} from './default-deps.js';

type R = { stdout: string; stderr: string; exitCode: number; failed: boolean };
const ok = (stdout: string): R => ({
  stdout,
  stderr: '',
  exitCode: 0,
  failed: false,
});
const err = (stderr: string): R => ({
  stdout: '',
  stderr,
  exitCode: 1,
  failed: false,
});
const LIMITED = err('gh: API rate limit exceeded for user ID 1. (HTTP 403)');

describe('withGatewayRetry', () => {
  it('retries a gateway error and then returns the answer', () => {
    const slept: number[] = [];
    const results = [
      err('gh: Server Error (HTTP 502)'),
      err('HTTP 504'),
      ok('{}'),
    ];
    const run = withGatewayRetry(
      () => results.shift()!,
      (ms) => slept.push(ms),
    );
    expect(run([]).exitCode).toBe(0);
    expect(slept).toEqual([2_000, 10_000]);
  });

  it('gives up after three retries, and never retries other failures', () => {
    let calls = 0;
    const down = withGatewayRetry(
      () => (calls++, err('HTTP 502')),
      () => undefined,
    );
    expect(down([]).exitCode).toBe(1);
    expect(calls).toBe(4);
    calls = 0;
    const broken = withGatewayRetry(
      () => (calls++, err('HTTP 500')),
      () => undefined,
    );
    expect(broken([]).exitCode).toBe(1);
    expect(calls).toBe(1);
  });
});

describe('withRateLimitWait', () => {
  it('fails at once when waiting is not enabled', () => {
    let calls = 0;
    const run = withRateLimitWait(() => (calls++, LIMITED), undefined, {});
    expect(run([]).exitCode).toBe(1);
    expect(calls).toBe(1);
  });

  it('waits for the reset and retries', () => {
    const slept: number[] = [];
    const results = [LIMITED, ok('{}')];
    const run = withRateLimitWait(
      () => results.shift()!,
      {
        maxWaitMs: 3_600_000,
        sleep: (ms) => slept.push(ms),
        nowMs: () => 1_000,
        resetAtMs: () => 61_000,
      },
      {},
    );
    expect(run([]).exitCode).toBe(0);
    expect(slept).toEqual([65_000]);
  });

  it('waits a minute on a secondary limit with no reset, and gives up after maxWaitMs', () => {
    const slept: number[] = [];
    const run = withRateLimitWait(
      () => LIMITED,
      {
        maxWaitMs: 150_000,
        sleep: (ms) => slept.push(ms),
        resetAtMs: () => null,
      },
      {},
    );
    expect(run([]).exitCode).toBe(1);
    expect(slept).toEqual([60_000, 60_000, 30_000]);
  });

  it('does not retry other failures', () => {
    let calls = 0;
    const run = withRateLimitWait(
      () => (calls++, err('HTTP 500')),
      { maxWaitMs: 1e9, sleep: () => undefined },
      {},
    );
    run([]);
    expect(calls).toBe(1);
  });
});

describe('createDefaultScanGitHubClient', () => {
  const target = { owner: 'acme', repo: 'widgets', repoDir: '.' };

  it('falls back to GraphQL when REST says too many files changed', async () => {
    const calls: string[][] = [];
    const client = createDefaultScanGitHubClient(target, {
      runGh: (args) => {
        calls.push([...args]);
        if (args[1] === 'graphql') {
          return ok(
            JSON.stringify({
              data: {
                repository: {
                  pullRequest: {
                    number: 7,
                    title: 't',
                    body: null,
                    author: { login: 'bot', __typename: 'Bot' },
                    headRefName: 'f',
                    headRefOid: 'abc',
                    labels: { nodes: [{ name: 'x' }] },
                    mergedAt: '2026-01-01T00:00:00Z',
                  },
                },
              },
            }),
          );
        }
        return err(
          'gh: The request could not be processed because too many files changed (HTTP 422)',
        );
      },
    });
    await expect(client.getPullRequest(7)).resolves.toEqual({
      number: 7,
      title: 't',
      body: null,
      authorLogin: 'bot',
      authorType: 'Bot',
      headRef: 'f',
      headSha: 'abc',
      labels: ['x'],
      mergedAt: '2026-01-01T00:00:00Z',
    });
    expect(calls.map((c) => c[1])).toEqual([
      'repos/acme/widgets/pulls/7',
      'graphql',
    ]);
  });

  it('returns a PR closed without merging, with no merge time, and null only for a 404', async () => {
    // tldraw/tldraw#10830: closed unmerged, its change landed in a maintainer's commit.
    const closed = createDefaultScanGitHubClient(target, {
      runGh: () =>
        ok(JSON.stringify({ number: 9, title: 't', body: 'b', user: { login: 'a', type: 'User' }, head: { ref: 'f', sha: 'abc' }, labels: [], state: 'closed', merged: false, merged_at: null })),
    });
    await expect(closed.getPullRequest(9)).resolves.toMatchObject({ number: 9, mergedAt: null });
    const missing = createDefaultScanGitHubClient(target, { runGh: () => err('gh: Not Found (HTTP 404)') });
    await expect(missing.getPullRequest(9)).resolves.toBeNull();
  });

  it('returns the stable repository ID from getRepo, or null when GitHub gives none', async () => {
    const withBody = (body: object) =>
      createDefaultScanGitHubClient(target, {
        runGh: () => ok(JSON.stringify(body)),
      }).getRepo();
    expect(
      await withBody({ id: 778899, default_branch: 'main', private: false }),
    ).toEqual({ defaultBranch: 'main', private: false, databaseId: 778899 });
    for (const id of [undefined, null, '778899', 0, -1, 1.5])
      expect(
        (await withBody({ id, default_branch: 'main' })).databaseId,
      ).toBeNull();
  });

  it('still throws on other REST failures and returns null on 404', async () => {
    const client = createDefaultScanGitHubClient(target, {
      runGh: (args) =>
        String(args[1]).endsWith('/1') ? err('HTTP 404') : err('HTTP 500'),
    });
    await expect(client.getPullRequest(1)).resolves.toBeNull();
    await expect(client.getPullRequest(2)).rejects.toThrow(
      /GitHub request failed/,
    );
  });

  it('keeps a GraphQL response whose only errors are aliases that were not found', () => {
    const partial = (type: string): R => ({
      stdout: JSON.stringify({
        data: { repository: { p1: { number: 1 }, p2: null } },
        errors: [{ type, message: 'Could not resolve to a PullRequest' }],
      }),
      stderr: 'gh: Could not resolve to a PullRequest with the number of 2.',
      exitCode: 1,
      failed: false,
    });
    const graphql = (type: string) =>
      createDefaultScanGitHubClient(target, {
        runGh: () => partial(type),
      }).graphql!('query{repository{p1:pullRequest(number:1){number}}}', {});
    // A commit message that names an issue: the other aliases are still read.
    expect(graphql('NOT_FOUND')).toEqual({
      repository: { p1: { number: 1 }, p2: null },
    });
    // Any other error still fails closed.
    expect(() => graphql('FORBIDDEN')).toThrow();
  });
});
