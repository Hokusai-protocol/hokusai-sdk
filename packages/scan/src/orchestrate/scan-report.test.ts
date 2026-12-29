import { describe, expect, it } from 'vitest';
import { completeCandidateFeaturesV1Fixture } from '../../../core/src/fixtures/candidate-features.js';
import { harvestedSurvivalLabelFixture } from '../../../core/src/fixtures/arbiter-survival-label.js';
import { runReportScan } from './scan-report.js';
import { ScanUpstreamError } from '../default-deps.js';
import type { MergeEvidenceResult } from './merge-evidence.js';
import type { GitCommandResult } from '../survival-labeller.js';
const merge = 'a'.repeat(40), parent = 'b'.repeat(40), head = 'c'.repeat(40);
describe('runReportScan', () => {
  it('does not expose upstream evidence details in a discovery failure', async () => {
    const runGit = (): GitCommandResult => ({ stdout: merge, stderr: '', exitCode: 0 });
    const now = () => new Date('2026-10-16T00:00:00Z');
    const promise = runReportScan({ owner: 'org', repo: 'repo', repoDir: '/repo', integrationBranch: 'develop' }, {
      runGit, now, labeller: { runGit, now, github: { getPrMetadata: () => null, listCrossReferences: () => [] } },
      github: { graphql: () => { throw new Error('PRIVATE_TITLE PRIVATE_PATH PRIVATE_AUTHOR'); }, async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; }, async getPullRequest() { await Promise.resolve(); return null; }, async listPullCommits() { await Promise.resolve(); return []; }, async getCheckConclusion() { await Promise.resolve(); return null; } },
    }, { scannerVersion: 'test' });
    await expect(promise).rejects.toThrow('Unable to discover historical PR landings');
  });
  it('assembles a report from injected dependencies without emitting raw GitHub text', async () => {
    let historical: MergeEvidenceResult | undefined;
    const runGit = (args: readonly string[]): GitCommandResult => ({
      stdout: args[0] === 'log' ? `${merge}\t${parent} ${head}\t1780272000\tMerge pull request #123 from org/agent` : '', stderr: '', exitCode: 0,
    });
    const label = () => [harvestedSurvivalLabelFixture];
    const draft = await runReportScan({ owner: 'org', repo: 'repo', repoDir: '/repo', integrationBranch: 'develop' }, {
      runGit, now: () => new Date('2026-10-16T00:00:00Z'), labeller: { runGit, github: { getPrMetadata: () => null, listCrossReferences: () => [] }, now: () => new Date('2026-10-16T00:00:00Z') },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest() { await Promise.resolve(); return { number: 123, title: 'TITLE_SECRET', body: 'BODY_SECRET', authorLogin: 'AUTHOR_SECRET', authorType: 'User', headRef: 'BRANCH_SECRET', headSha: head, labels: [], mergedAt: '2026-06-01T00:00:00Z' }; },
        async listPullCommits() { await Promise.resolve(); return ['TRAILER_SECRET']; }, async getCheckConclusion() { await Promise.resolve(); return 'success'; },
      },
      extract: () => completeCandidateFeaturesV1Fixture,
      label,
    }, { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0', onMergeEvidence: (value) => { historical = value; } });
    const bytes = JSON.stringify(draft);
    for (const secret of ['TITLE_SECRET', 'BODY_SECRET', 'AUTHOR_SECRET', 'BRANCH_SECRET', 'TRAILER_SECRET']) expect(bytes).not.toContain(secret);
    expect(draft.prs).toHaveLength(1);
    expect(draft.coverage.prs_enumerated).toBe(1);
    expect(historical?.rows[0]?.agent_at_merge).toBe('unknown');
    expect(historical?.missing.landing_unavailable).toBeGreaterThan(0);
    expect(bytes).not.toContain('agent_at_merge');
  });
});

describe('per-PR work a scan no longer does', () => {
  it('reads diff statistics without a checkout and never asks for check runs', async () => {
    const gitCalls: string[] = [];
    const runGit = (args: readonly string[]): GitCommandResult => {
      gitCalls.push(args.join(' '));
      return { stdout: args[0] === 'log' ? `${merge}\t${parent} ${head}\t1780272000\tMerge pull request #123 from org/agent` : '', stderr: '', exitCode: 0 };
    };
    const draft = await runReportScan({ owner: 'org', repo: 'repo', repoDir: '/nonexistent-repo', integrationBranch: 'develop' }, {
      runGit, now: () => new Date('2026-10-16T00:00:00Z'), labeller: { runGit, github: { getPrMetadata: () => null, listCrossReferences: () => [] }, now: () => new Date('2026-10-16T00:00:00Z') },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest() { await Promise.resolve(); return { number: 123, title: 't', body: null, authorLogin: 'a', authorType: 'User', headRef: 'b', headSha: head, labels: [], mergedAt: '2026-06-01T00:00:00Z' }; },
        async listPullCommits() { await Promise.resolve(); return ['m']; },
        async getCheckConclusion() { await Promise.resolve(); throw new Error('check runs requested'); },
      },
      label: () => [harvestedSurvivalLabelFixture],
    }, { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0', staticAnalysis: 'off' });
    expect(draft.prs).toHaveLength(1);
    expect(gitCalls.some((call) => call.includes('worktree') || call.includes('checkout'))).toBe(false);
  });
});

describe('the PR cap', () => {
  it('counts PRs, not commits pushed without one', async () => {
    const sha = (digit: string) => digit.repeat(40);
    // Oldest first: three PRs, then more direct pushes than the cap.
    const subjects = ['Merge pull request #1 from org/a', 'Merge pull request #2 from org/b', 'Merge pull request #3 from org/c', 'push', 'push', 'push'];
    const runGit = (args: readonly string[]): GitCommandResult => ({
      stdout: args[0] === 'log' ? subjects.map((subject, i) => `${sha(String(i + 1))}\t${parent} ${head}\t${1780272000 + i * 60}\t${subject}`).join('\n') : '', stderr: '', exitCode: 0,
    });
    const now = () => new Date('2026-10-16T00:00:00Z');
    const draft = await runReportScan({ owner: 'org', repo: 'repo', repoDir: '/nonexistent-repo', integrationBranch: 'develop' }, {
      runGit, now, labeller: { runGit, now, github: { getPrMetadata: () => null, listCrossReferences: () => [] } },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest(number: number) { await Promise.resolve(); return { number, title: 't', body: null, authorLogin: 'a', authorType: 'User', headRef: 'b', headSha: head, labels: [], mergedAt: '2026-06-01T00:00:00Z' }; },
        async listPullCommits() { await Promise.resolve(); return ['m']; },
        async getCheckConclusion() { await Promise.resolve(); return null; },
      },
      label: () => [harvestedSurvivalLabelFixture],
    }, { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0', maxPrs: 2 });
    expect(draft.prs.map((pr) => pr.pr_number).sort()).toEqual([2, 3]);
  });
});

describe('a window that ends before the clock', () => {
  it('reports only PRs old enough, and still dates outcomes from the clock', async () => {
    const recent = 'e'.repeat(40);
    const runGit = (args: readonly string[]): GitCommandResult => ({
      stdout: args[0] === 'log'
        ? [`${recent}\t${merge} ${head}\t1790812800\tMerge pull request #124 from org/agent`, `${merge}\t${parent} ${head}\t1780272000\tMerge pull request #123 from org/agent`].join('\n')
        : '', stderr: '', exitCode: 0,
    });
    const now = () => new Date('2026-10-16T00:00:00Z');
    const scan = (minAgeDays: number) => runReportScan({ owner: 'org', repo: 'repo', repoDir: '/repo', integrationBranch: 'develop' }, {
      runGit, now, labeller: { runGit, github: { getPrMetadata: () => null, listCrossReferences: () => [] }, now },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest(number: number) { await Promise.resolve(); return { number, title: '', body: '', authorLogin: 'a', authorType: 'User', headRef: 'b', headSha: head, labels: [], mergedAt: '2026-06-01T00:00:00Z' }; },
        async listPullCommits() { await Promise.resolve(); return ['']; }, async getCheckConclusion() { await Promise.resolve(); return 'success'; },
      },
      extract: () => completeCandidateFeaturesV1Fixture,
      label: () => [harvestedSurvivalLabelFixture],
    }, { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0', minAgeDays });
    // #124 merged 15 days before the clock.
    expect((await scan(0)).prs.map((pr) => pr.pr_number).sort()).toEqual([123, 124]);
    const aged = await scan(30);
    expect(aged.prs.map((pr) => pr.pr_number)).toEqual([123]);
    expect(aged.scan.window.merged_to).toBe('2026-09-16T00:00:00.000Z');
    expect(aged.scan.as_of).toBe('2026-10-16T00:00:00.000Z');
  });
});

describe('a PR closed without merging whose change landed', () => {
  it('is reported, dated by its landing commit; a PR GitHub does not have is still skipped', async () => {
    const other = 'e'.repeat(40);
    const runGit = (args: readonly string[]): GitCommandResult => ({
      stdout: args[0] === 'log'
        ? [`${other}\t${merge} ${head}\t1780358400\tAdd a thing (#999)`, `${merge}\t${parent} ${head}\t1780272000\tDeclare undeclared deps (#123)`].join('\n')
        : '', stderr: '', exitCode: 0,
    });
    const now = () => new Date('2026-10-16T00:00:00Z');
    const diagnostics: string[] = [];
    const draft = await runReportScan({ owner: 'org', repo: 'repo', repoDir: '/repo', integrationBranch: 'develop' }, {
      runGit, now, labeller: { runGit, github: { getPrMetadata: () => null, listCrossReferences: () => [] }, now },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest(number: number) { await Promise.resolve(); return number === 123 ? { number, title: 't', body: null, authorLogin: 'a', authorType: 'User', headRef: 'b', headSha: head, labels: [], mergedAt: null } : null; },
        async listPullCommits() { await Promise.resolve(); return ['m']; }, async getCheckConclusion() { await Promise.resolve(); return 'success'; },
      },
      extract: () => completeCandidateFeaturesV1Fixture,
      label: () => [harvestedSurvivalLabelFixture],
      onDiagnostic: (line) => diagnostics.push(line),
    }, { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0' });
    expect(draft.prs.map((pr) => [pr.pr_number, pr.merged_at])).toEqual([[123, '2026-06-01T00:00:00.000Z']]);
    expect(diagnostics).toContain('warn: GitHub could not find PR #999; skipped');
  });
});

describe('incremental report cache', () => {
  it('reuses immutable metadata and matured labels while matching a full scan', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-report-state-'));
    let now = new Date('2026-06-10T00:00:00Z');
    let prLookups = 0, extractions = 0, labels = 0;
    const runGit = (args: readonly string[]): GitCommandResult => ({
      stdout: args[0] === 'log' && !args.some((arg) => arg === `${merge}..develop`) ? `${merge}\t${parent} ${head}\t1780272000\tMerge pull request #123 from org/agent` : '', stderr: '', exitCode: 0,
    });
    const deps = {
      runGit, now: () => now,
      labeller: { runGit, github: { getPrMetadata: () => null, listCrossReferences: () => [] }, now: () => now },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest() { await Promise.resolve(); prLookups++; return { number: 123, title: 'private title', body: 'private body', authorLogin: 'private author', authorType: 'User', headRef: 'branch', headSha: head, labels: [], mergedAt: '2026-06-01T00:00:00Z' }; },
        async listPullCommits() { await Promise.resolve(); return ['private commit']; }, async getCheckConclusion() { await Promise.resolve(); return null; },
      },
      extract: () => { extractions++; return completeCandidateFeaturesV1Fixture; },
      label: (() => {
        labels++;
        return [labels === 1 ? { ...harvestedSurvivalLabelFixture, outcome: { ...harvestedSurvivalLabelFixture.outcome, reason_codes: ['missing_horizon'] } } : harvestedSurvivalLabelFixture];
      }) as never,
    };
    const target = { owner: 'org', repo: 'repo', repoDir: '/repo', integrationBranch: 'develop' };
    const options = { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0', stateDir };
    try {
      await runReportScan(target, deps, options);
      now = new Date('2026-10-16T00:00:00Z');
      const incremental = await runReportScan(target, deps, options);
      expect(prLookups).toBe(1);
      expect(extractions).toBe(1);
      expect(labels).toBe(2);
      const cacheBytes = fs.readFileSync(path.join(stateDir, 'prs.jsonl'), 'utf8');
      for (const secret of ['private title', 'private body', 'private author', 'private commit']) expect(cacheBytes).not.toContain(secret);
      const fullOptions = { horizons: options.horizons, scannerVersion: options.scannerVersion };
      const full = await runReportScan(target, deps, fullOptions);
      expect(incremental.aggregates).toEqual(full.aggregates);
      expect(incremental.coverage).toEqual(full.coverage);
      expect(incremental.prs).toEqual(full.prs);
    } finally { fs.rmSync(stateDir, { recursive: true, force: true }); }
  });
});

describe('an interrupted scan', () => {
  it('resumes without repeating finished PRs and matches a single pass', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-report-resume-'));
    const recent = 'e'.repeat(40);
    const runGit = (args: readonly string[]): GitCommandResult => ({
      stdout: args[0] === 'log'
        ? [`${recent}\t${merge} ${head}\t1790812800\tMerge pull request #124 from org/agent`, `${merge}\t${parent} ${head}\t1780272000\tMerge pull request #123 from org/agent`].join('\n')
        : '', stderr: '', exitCode: 0,
    });
    const now = () => new Date('2026-10-16T00:00:00Z');
    const extracted: number[] = [];
    const scan = (stateDir: string, killAfter: number | null) => runReportScan({ owner: 'org', repo: 'repo', repoDir: '/repo', integrationBranch: 'develop' }, {
      runGit, now, labeller: { runGit, github: { getPrMetadata: () => null, listCrossReferences: () => [] }, now },
      github: {
        async getRepo() { await Promise.resolve(); return { defaultBranch: 'develop', private: false }; },
        async getPullRequest(number: number) { await Promise.resolve(); return { number, title: '', body: '', authorLogin: 'a', authorType: 'User', headRef: 'b', headSha: head, labels: [], mergedAt: '2026-06-01T00:00:00Z' }; },
        async listPullCommits() { await Promise.resolve(); return ['']; }, async getCheckConclusion() { await Promise.resolve(); return 'success'; },
      },
      extract: (pr) => { if (killAfter !== null && extracted.length >= killAfter) throw new ScanUpstreamError('killed'); extracted.push(pr.prNumber); return completeCandidateFeaturesV1Fixture; },
      label: () => [harvestedSurvivalLabelFixture],
    }, { horizons: [harvestedSurvivalLabelFixture.horizon_days], scannerVersion: '1.0.0', stateDir });
    try {
      const interrupted = path.join(root, 'interrupted');
      await expect(scan(interrupted, 1)).rejects.toThrow(ScanUpstreamError);
      expect(extracted).toHaveLength(1);
      // Nothing that reads as a finished checkpoint, and no PR text.
      expect(fs.existsSync(path.join(interrupted, 'state.json'))).toBe(false);
      expect(fs.readFileSync(path.join(interrupted, 'progress.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
      const resumed = await scan(interrupted, null);
      expect(extracted).toHaveLength(2);
      expect(new Set(extracted).size).toBe(2);
      expect(fs.existsSync(path.join(interrupted, 'state.json'))).toBe(true);
      expect(fs.existsSync(path.join(interrupted, 'progress.jsonl'))).toBe(false);
      const single = await scan(path.join(root, 'single'), null);
      expect(resumed).toEqual(single);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});
