import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runScanCli } from '../cli-core.js';
import type { GitRunner } from '../survival-labeller.js';
import { collectOutcomes, type OutcomePr } from './outcomes.js';

const BRANCH = 'auto/integration';
const landed: { number: number; sha: string; at: string; title: string; body: string }[] = [];
let dir: string;
let runGit: GitRunner;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'scan-outcomes-'));
  const git = (at: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_AUTHOR_DATE: at,
        GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_DATE: at,
      },
    }).trim();
  runGit = (args) => {
    const result = spawnSync('git', [...args], { cwd: dir, encoding: 'utf8' });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status ?? 1 };
  };
  const land = (number: number, at: string, title: string, body = '') => {
    writeFileSync(join(dir, `file-${number}.txt`), `change ${number}\n`);
    git(at, 'add', '.');
    git(at, 'commit', '-q', '-m', `${title} (#${number})\n\n${body}`);
    landed.push({ number, sha: git(at, 'rev-parse', 'HEAD'), at, title, body });
  };
  const revert = (number: number, at: string, original: number) => {
    const { sha, title } = landed.find((pr) => pr.number === original)!;
    land(number, at, `Revert "${title} (#${original})"`, `This reverts commit ${sha}.`);
  };
  git('2026-01-01T00:00:00Z', 'init', '-q', '-b', BRANCH);
  git('2026-01-01T00:00:00Z', 'commit', '-q', '--allow-empty', '-m', 'root');
  land(1, '2026-01-05T00:00:00Z', 'reverted in time');
  land(2, '2026-01-06T00:00:00Z', 'held up');
  land(3, '2026-01-07T00:00:00Z', 'reverted too late');
  revert(4, '2026-01-10T00:00:00Z', 1);
  revert(5, '2026-02-20T00:00:00Z', 3);
  land(6, '2026-03-20T00:00:00Z', 'recent');
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const graphql = (query: string) => {
  if (!query.includes('search(')) return { repository: {} };
  return {
    search: {
      issueCount: landed.length,
      pageInfo: { endCursor: null, hasNextPage: false },
      nodes: landed.map((pr) => ({
        number: pr.number,
        url: `https://github.com/example/repo/pull/${pr.number}`,
        mergedAt: pr.at,
        baseRefName: BRANCH,
        headRefOid: pr.sha,
        title: pr.title,
        body: pr.body,
        mergeCommit: { oid: pr.sha },
        author: { login: 'someone', __typename: 'User' },
        labels: { nodes: [] },
        closingIssuesReferences: { nodes: [] },
        commits: { totalCount: 1 },
      })),
    },
  };
};
const pr = (number: number): OutcomePr => ({ pr_number: number, merge_sha: landed.find((item) => item.number === number)!.sha });
const outcomes = (prs: OutcomePr[], overrides: Partial<Parameters<typeof collectOutcomes>[0]> = {}) =>
  collectOutcomes({
    target: { owner: 'example', repo: 'repo', repoDir: dir, integrationBranch: BRANCH, integrationMode: 'direct' },
    runGit,
    graphql,
    prs,
    definition: 'cr-0.2.0',
    horizonDays: 30,
    asOf: new Date('2026-04-01T00:00:00Z'),
    ...overrides,
  });
const brief = (rows: ReturnType<typeof outcomes>) => rows.map((row) => [row.pr_number, row.status, row.reworked]);

describe('collectOutcomes', () => {
  it('answers for the PRs it is given, in order, on an integration branch', () => {
    const rows = outcomes([pr(3), pr(1), pr(2), pr(6)]);
    expect(brief(rows)).toEqual([
      [3, 'known', false], // reverted after 44 days
      [1, 'known', true],
      [2, 'known', false],
      [6, 'immature', null],
    ]);
    expect(rows[1]).toEqual({
      repo: 'example/repo', branch: BRANCH, ...pr(1), status: 'known', reworked: true, reasons: ['revert'],
      definition: 'cr-0.2.0', horizon_days: 30, labeller_version: '1.0.0', as_of: '2026-04-01T00:00:00.000Z',
    });
  });

  it('uses the horizon it is given', () => {
    expect(brief(outcomes([pr(3)], { horizonDays: 60 }))).toEqual([[3, 'known', true]]);
  });

  it('waits for the whole horizon, even when a fix has already landed', () => {
    expect(brief(outcomes([pr(1)], { asOf: new Date('2026-02-03T23:59:59Z') }))).toEqual([[1, 'immature', null]]);
    expect(brief(outcomes([pr(1)], { asOf: new Date('2026-02-04T00:00:00Z') }))).toEqual([[1, 'known', true]]);
  });

  it('never calls a PR it could not cover "not reworked"', () => {
    const unknownCommit = { pr_number: 2, merge_sha: 'f'.repeat(40) };
    const wrongCommit = { pr_number: 2, merge_sha: pr(3).merge_sha };
    expect(brief(outcomes([unknownCommit, wrongCommit]))).toEqual([[2, 'not_covered', null], [2, 'not_covered', null]]);
  });

  it('fails as a whole when GitHub does', () => {
    expect(() => outcomes([pr(2)], { graphql: () => { throw new Error('HTTP 502'); } })).toThrow('HTTP 502');
  });
});

describe('outcomes command', () => {
  const run = (...args: string[]) => {
    const stderr: string[] = [];
    const result = runScanCli(['outcomes', '--repo', dir, ...args], { writeStdout: () => {}, writeStderr: (text) => stderr.push(text), env: {} });
    return { code: result.exitCode, stderr: stderr.join('') };
  };
  const base = ['--github-repo', 'example/repo', '--branch', BRANCH, '--definition', 'cr-0.2.0'];
  it.each([
    ['a definition it knows', ['--github-repo', 'example/repo', '--branch', BRANCH, '--definition', 'cr-9.9.9'], '--definition must be one of'],
    ['one horizon', [...base, '--horizon', '14,30'], '--horizon takes one of'],
    ['a PR list', base, 'requires --prs'],
    ['GitHub', [...base, '--offline'], 'cannot run --offline'],
  ])('needs %s', (_name, args, message) => {
    expect(run(...args)).toEqual({ code: 2, stderr: expect.stringContaining(message) as string });
  });
  it('refuses a malformed PR list', () => {
    const path = join(dir, 'prs.json');
    writeFileSync(path, JSON.stringify([{ pr_number: 1, merge_sha: 'abc' }]));
    expect(run(...base, '--prs', path)).toEqual({ code: 2, stderr: expect.stringContaining('40-character merge_sha') as string });
  });
});
