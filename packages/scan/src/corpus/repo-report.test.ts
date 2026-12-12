import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateArbiterReportV2, type ArbiterSurvivalLabelV1 } from '@hokusai/core';
import { harvestedSurvivalLabelFixture } from '../../../core/src/fixtures/arbiter-survival-label.js';
import type { CorpusPrRecord } from './enumerate.js';
import { agentAtMerge, buildCorpusRepoReport, runCorpusRepoReportCli } from './repo-report.js';

const REPO = 'acme/widgets';
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const SECRET = 'TOP-SECRET-PR-TEXT';
const dirs: string[] = [];
type ReportPr = { pr_number: number; agent_at_merge: string; features: Record<string, unknown>; labels: { horizon_days: number }[] };
type Report = { schema_version: string; repo: unknown; retrospective: { status: string; unavailable_reasons: string[] }; prs: ReportPr[] };
const parse = (json: string) => JSON.parse(json) as Report;
const prOf = (report: Report, n: number) => report.prs.find((pr) => pr.pr_number === n)!;
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function s2Row(n: number, horizon: 14 | 30 | 60): ArbiterSurvivalLabelV1 {
  const row: ArbiterSurvivalLabelV1 = structuredClone(harvestedSurvivalLabelFixture);
  row.prUrl = url(n);
  row.horizon_days = horizon;
  return row;
}

function record(n: number, base: string, merge: string, mergedAt: string, overrides: Partial<CorpusPrRecord> = {}): CorpusPrRecord {
  return {
    repo: REPO, pr_number: n, pr_url: url(n), merged_at: mergedAt, base_ref: 'main', head_sha: null,
    merge_sha: merge, base_sha: base, landed_sha: merge, member_commits: 1, landed_by: 'squash', batched: false,
    relanded_merge_shas: [], author_login: 'dev', author_type: 'User', labels: [], closing_issues: [],
    title: `${SECRET} title ${n}`, body: `${SECRET} body ${n}`, ...overrides,
  };
}

/** A finished corpus directory for one repo: records, labels, features and a bare clone. No evidence capture. */
function corpusRepo() {
  const root = mkdtempSync(join(tmpdir(), 'corpus-repo-report-'));
  dirs.push(root);
  const work = join(root, 'work');
  const repoDir = join(root, 'corpus', 'acme__widgets');
  mkdirSync(work, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  const git = (args: string[], date = '2026-04-01T00:00:00Z') => execFileSync('git', ['-C', work, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@x', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@x' },
  }).trim();
  git(['init', '-q', '-b', 'main']);
  const commit = (files: Record<string, string>, message: string, date: string) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), body);
      git(['add', path], date);
    }
    git(['commit', '-q', '-m', message], date);
    return git(['rev-parse', 'HEAD'], date);
  };
  const c0 = commit({ 'README.md': 'hi\n' }, 'base', '2026-03-01T00:00:00Z');
  const c1 = commit({ 'src/a.ts': 'export const a = 1;\n', 'src/a.test.ts': 'test\n' }, 'Add a (#1)', '2026-04-10T00:00:00Z');
  const c2 = commit({ 'src/b.ts': 'export const b = 2;\nexport const c = 3;\n' }, 'Add b (#2)', '2026-05-10T00:00:00Z');
  const c3 = commit({ 'src/c.ts': 'late\n' }, 'Late (#3)', '2026-08-10T00:00:00Z');
  execFileSync('git', ['clone', '-q', '--bare', work, join(repoDir, 'repo.git')]);

  const records = [
    record(1, c0, c1, '2026-04-10T00:00:00Z'),
    record(2, c1, c2, '2026-05-10T00:00:00Z', { author_login: 'codex-bot', author_type: 'Bot' }),
    // Merged after the window: not in the report.
    record(3, c2, c3, '2026-08-10T00:00:00Z'),
  ];
  writeFileSync(join(repoDir, 'enumeration.json'), JSON.stringify({ branch: 'main' }));
  writeFileSync(join(repoDir, 'prs.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const labels = [1, 2, 3].flatMap((n) => [14, 30, 60].map((h) => s2Row(n, h as 14 | 30 | 60)));
  writeFileSync(join(repoDir, 's2.jsonl.gz'), gzipSync(labels.map((l) => JSON.stringify(l)).join('\n') + '\n'));
  const features = [
    { pr_number: 1, merge_sha: c1, features: { 'feature.agent.marker_present': false } },
    { pr_number: 2, merge_sha: c2, features: { 'feature.agent.marker_present': true } },
  ];
  writeFileSync(join(repoDir, 'features.jsonl.gz'), gzipSync(features.map((f) => JSON.stringify(f)).join('\n') + '\n'));
  return { root, repoDir };
}

describe('buildCorpusRepoReport', () => {
  let corpus: ReturnType<typeof corpusRepo>;
  const build = () => buildCorpusRepoReport({ repo: REPO, repoDir: corpus.repoDir, mergedFrom: '2026-04-01', mergedUntil: '2026-08-01', asOf: '2026-10-01T00:00:00.000Z', scannerVersion: '0.9.0' });
  beforeAll(() => { corpus = corpusRepo(); });

  it('emits a valid v2 report for the window, with the retrospective unavailable', () => {
    const result = build();
    const report = parse(result.json);
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.schema_version).toBe('arbiter_report/v2');
    expect(report.repo).toEqual({ host: 'github', owner: 'acme', name: 'widgets' });
    expect(report.retrospective.status).toBe('unavailable');
    expect(report.retrospective.unavailable_reasons).toEqual(['no_artifact']);
    expect(report.prs.map((pr) => pr.pr_number)).toEqual([1, 2]);
    expect(result).toMatchObject({ prs: 2, without_evidence: 2, without_diff: 0, missing_labels: 0 });
  });

  it('reads diff features from the local clone and labels from the S2 file', () => {
    const report = parse(build().json);
    const pr1 = prOf(report, 1);
    expect(pr1.features).toMatchObject({ files_touched: 2, lines_added: 2, lines_deleted: 0, tests_changed: true });
    expect(pr1.labels.map((l) => l.horizon_days)).toEqual([14, 30, 60]);
  });

  it('takes agent_at_merge from the merge-time marker, and never reads a missing identity as no agent', () => {
    const report = parse(build().json);
    const at = (n: number) => prOf(report, n).agent_at_merge;
    expect(at(2)).toBe('agent');
    // #1 has no marker but no evidence either, so its identity is unknown.
    expect(at(1)).toBe('unknown');
  });

  it('is deterministic and carries no PR text', () => {
    const first = build().json;
    expect(build().json).toBe(first);
    expect(first).not.toContain(SECRET);
  });
});

describe('agentAtMerge', () => {
  const known = { author_login: 'dev', author_type: 'User' };
  it('follows the scanner rule', () => {
    expect(agentAtMerge(known, { head_ref: 'feature' }, true)).toBe('agent');
    expect(agentAtMerge(known, { head_ref: 'feature' }, false)).toBe('not_agent_signal');
    expect(agentAtMerge(known, { head_ref: null }, false)).toBe('unknown');
    expect(agentAtMerge({ author_login: null, author_type: 'User' }, { head_ref: 'x' }, false)).toBe('unknown');
    expect(agentAtMerge(known, null, false)).toBe('unknown');
    expect(agentAtMerge(known, { head_ref: 'feature' }, null)).toBe('unknown');
  });
});

describe('corpus-repo-report CLI', () => {
  it('writes the report and a counts-only summary, and fails a repo with an incomplete corpus', () => {
    const corpus = corpusRepo();
    const out: string[] = [];
    const err: string[] = [];
    const io = { writeStdout: (t: string) => out.push(t), writeStderr: (t: string) => err.push(t), cwd: corpus.root };
    const args = ['--cache-dir', 'corpus', '--merged-from', '2026-04-01', '--merged-until', '2026-08-01', '--as-of', '2026-10-01T00:00:00.000Z', '--out', 'reports'];
    expect(runCorpusRepoReportCli([...args, '--repo', REPO], io, '0.9.0').exitCode).toBe(0);
    expect(out.join('')).toContain('acme/widgets: 2 PRs');
    expect(runCorpusRepoReportCli([...args, '--repo', 'acme/missing'], io, '0.9.0').exitCode).toBe(3);
    expect(err.join('')).toContain('missing enumeration.json');
    expect(runCorpusRepoReportCli(['--repo', REPO], io, '0.9.0').exitCode).toBe(2);
  });
});
