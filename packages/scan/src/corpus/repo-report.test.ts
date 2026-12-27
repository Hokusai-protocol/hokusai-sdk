import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonicalHash, validateArbiterReportV2, type ArbiterSurvivalLabelV1 } from '@hokusai/core';
import { harvestedSurvivalLabelFixture } from '../../../core/src/fixtures/arbiter-survival-label.js';
import type { CorpusPrRecord } from './enumerate.js';
import { agentAtMergeOf, measureCorpusRepo } from './pr-measure.js';
import { buildCorpusRepoReport, runCorpusRepoReportCli, targetOf, withNamedAgent } from './repo-report.js';

const REPO = 'acme/widgets';
const url = (n: number) => `https://github.com/${REPO}/pull/${n}`;
const SECRET = 'TOP-SECRET-PR-TEXT';
const dirs: string[] = [];
type ReportTarget = { target: string; horizon_days: number; status: string; positive: boolean | null };
type ReportPr = { pr_number: number; agent_at_merge: string; author_is_bot?: boolean; dependency_bot?: boolean; attribution: { agent: { status: string }; harness: { id: string | null; methods: string[] } }; features: Record<string, unknown>; labels: { horizon_days: number }[]; targets: ReportTarget[] };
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

function correctiveRow(label: ArbiterSurvivalLabelV1, envelope: Record<string, string> = {}) {
  return {
    schema_version: '1.0.0', record_type: 'corrective', prUrl: label.prUrl, horizon_days: label.horizon_days,
    label_provenance: label.label_provenance, base_label_hash: canonicalHash(label), corrective: false as boolean | null,
    confidence: null, reason_codes: [], repair_pair_ids: [],
    envelope: { schema_version: '1.0.0', definition_version: 'cr-0.2.0', labeller_version: 'test', integration_branch: 'main', as_of: '2026-10-01T00:00:00.000Z', computed_at: '2026-10-01T00:00:00.000Z', ...envelope },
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
  const c4 = commit({ 'package.json': '{}\n' }, 'Bump left-pad (#4)', '2026-06-01T00:00:00Z');
  const c3 = commit({ 'src/c.ts': 'late\n' }, 'Late (#3)', '2026-08-10T00:00:00Z');
  execFileSync('git', ['clone', '-q', '--bare', work, join(repoDir, 'repo.git')]);

  const records = [
    record(1, c0, c1, '2026-04-10T00:00:00Z'),
    // The Codex connector's bot account names the agent.
    record(2, c1, c2, '2026-05-10T00:00:00Z', { author_login: 'chatgpt-codex-connector[bot]', author_type: 'Bot' }),
    // Merged after the window: not in the report.
    record(3, c4, c3, '2026-08-10T00:00:00Z'),
    record(4, c2, c4, '2026-06-01T00:00:00Z', { author_login: 'dependabot[bot]', author_type: 'Bot' }),
  ];
  writeFileSync(join(repoDir, 'enumeration.json'), JSON.stringify({ branch: 'main' }));
  writeFileSync(join(repoDir, 'prs.jsonl'), records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const labels = records.flatMap((r) => [14, 30, 60].map((h) => s2Row(r.pr_number, h as 14 | 30 | 60)));
  writeFileSync(join(repoDir, 's2.jsonl.gz'), gzipSync(labels.map((l) => JSON.stringify(l)).join('\n') + '\n'));
  // #1 is reworked within 30 days; #2's 60-day label is unresolved; #3's 60-day horizon has not passed.
  const corrective = labels.map((label) => {
    const n = Number(label.prUrl.split('/').at(-1));
    const outcome = n === 1 && label.horizon_days >= 30 ? true : (n === 2 && label.horizon_days === 60) || (n === 3 && label.horizon_days === 60) ? null : false;
    return { ...correctiveRow(label), corrective: outcome };
  });
  writeFileSync(join(repoDir, 'corrective.cr-0.2.0.jsonl.gz'), gzipSync(corrective.map((r) => JSON.stringify(r)).join('\n') + '\n'));
  const feature = (r: CorpusPrRecord, isBot: boolean, dependencyBot: boolean) => ({
    pr_number: r.pr_number, merge_sha: r.merge_sha, as_of: r.merged_at,
    features: { 'feature.author.is_bot': isBot, 'segment.author.dependency_bot': dependencyBot, 'feature.agent.marker_present': true },
  });
  const features = [feature(records[0]!, false, false), feature(records[1]!, true, false), feature(records[2]!, false, false), feature(records[3]!, true, true)];
  writeFileSync(join(repoDir, 'features.jsonl.gz'), gzipSync(features.map((f) => JSON.stringify(f)).join('\n') + '\n'));
  return { root, repoDir };
}

describe('buildCorpusRepoReport', () => {
  let corpus: ReturnType<typeof corpusRepo>;
  const build = (featuresFrom?: string) => buildCorpusRepoReport({ featuresFrom, repo: REPO, repoDir: corpus.repoDir, mergedFrom: '2026-04-01', mergedUntil: '2026-08-01', asOf: '2026-10-01T00:00:00.000Z', scannerVersion: '0.9.0' });
  beforeAll(() => { corpus = corpusRepo(); });

  it('emits a valid v2 report for the window, with the retrospective unavailable', () => {
    const result = build();
    const report = parse(result.json);
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.schema_version).toBe('arbiter_report/v2');
    expect(report.repo).toEqual({ host: 'github', owner: 'acme', name: 'widgets' });
    expect(report.retrospective.status).toBe('unavailable');
    expect(report.retrospective.unavailable_reasons).toEqual(['no_artifact']);
    expect(report.prs.map((pr) => pr.pr_number)).toEqual([1, 2, 4]);
    expect(result).toMatchObject({ prs: 3, without_evidence: 3, without_diff: 0, missing_labels: 0 });
  });

  it('reads diff features from the local clone and labels from the S2 file', () => {
    const report = parse(build().json);
    const pr1 = prOf(report, 1);
    expect(pr1.features).toMatchObject({ files_touched: 2, lines_added: 2, lines_deleted: 0, tests_changed: true });
    expect(pr1.labels.map((l) => l.horizon_days)).toEqual([14, 30, 60]);
  });

  it('takes agent_at_merge from the public attribution, not the training marker', () => {
    const report = parse(build().json);
    const at = (n: number) => prOf(report, n).agent_at_merge;
    // Every fixture PR has marker_present true; only #2 names an agent.
    expect(at(2)).toBe('agent');
    expect(at(1)).toBe('not_agent_signal');
    expect(at(4)).toBe('not_agent_signal');
  });

  it('names the agent from the public attribution, only on agent PRs', () => {
    const report = parse(build().json);
    // The scanner's own harness evidence never names the Codex connector's bot account.
    expect(prOf(report, 2).attribution).toMatchObject({ agent: { status: 'agent' }, harness: { id: 'codex', methods: ['bot_author'] } });
    for (const n of [1, 4]) expect(prOf(report, n).attribution.harness).toEqual({ id: null, confidence: null, methods: [] });
  });

  it('marks bot and dependency-bot authors from the feature row', () => {
    const report = parse(build().json);
    const flags = (n: number) => [prOf(report, n).author_is_bot, prOf(report, n).dependency_bot];
    expect(flags(1)).toEqual([false, false]);
    expect(flags(2)).toEqual([true, false]);
    expect(flags(4)).toEqual([true, true]);
  });

  it('reads cr-0.2.0 targets from the stored corrective labels', () => {
    const report = parse(build().json);
    const targets = (n: number) => prOf(report, n).targets.map((t) => [t.target, t.horizon_days, t.status, t.positive]);
    expect(targets(1)).toEqual([['cr-0.2.0', 14, 'mature', false], ['cr-0.2.0', 30, 'mature', true], ['cr-0.2.0', 60, 'mature', true]]);
    expect(targets(2)).toEqual([['cr-0.2.0', 14, 'mature', false], ['cr-0.2.0', 30, 'mature', false], ['cr-0.2.0', 60, 'missing', null]]);
  });

  it('reuses features from an earlier report, but never its attribution or labels', () => {
    const full = build().json;
    expect(build(full).json).toBe(full);
    const stale = JSON.parse(full) as Report;
    prOf(stale, 1).features.files_touched = 9;
    Object.assign(prOf(stale, 2), { agent_at_merge: 'unknown', labels: [], targets: [] });
    prOf(stale, 2).attribution.harness.id = null;
    stale.prs = stale.prs.filter((pr) => pr.pr_number !== 4);
    const rebuilt = parse(build(JSON.stringify(stale)).json);
    expect(prOf(rebuilt, 1).features.files_touched).toBe(9);
    expect(prOf(rebuilt, 2)).toEqual(prOf(parse(full), 2));
    expect(prOf(rebuilt, 4)).toEqual(prOf(parse(full), 4));
    expect(() => build(full.replace('"widgets"', '"other"'))).toThrow('another repo');
  });

  it('is deterministic and carries no PR text', () => {
    const first = build().json;
    expect(build().json).toBe(first);
    expect(first).not.toContain(SECRET);
  });
});

describe('measureCorpusRepo', () => {
  const measure = (repoDir: string) => measureCorpusRepo({ repoDir, asOf: '2026-10-01T00:00:00.000Z', horizons: [14, 30, 60] });
  const rewriteCorrective = (repoDir: string, edit: (row: ReturnType<typeof correctiveRow>, i: number) => unknown) => {
    const rows = gunzipSync(readFileSync(join(repoDir, 'corrective.cr-0.2.0.jsonl.gz'))).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ReturnType<typeof correctiveRow>);
    writeFileSync(join(repoDir, 'corrective.cr-0.2.0.jsonl.gz'), gzipSync(rows.map((r, i) => edit(r, i)).filter((r) => r !== null).map((r) => JSON.stringify(r)).join('\n') + '\n'));
  };

  it('measures every PR in the directory, with immature horizons kept apart from unresolved ones', () => {
    const rows = measure(corpusRepo().repoDir);
    expect(rows.map((m) => m.pr_number)).toEqual([1, 2, 3, 4]);
    const late = rows.find((m) => m.pr_number === 3)!;
    expect(late.outcomes[60]).toEqual({ corrective: null, status: 'immature' });
    expect(rows.find((m) => m.pr_number === 2)!.outcomes[60]).toEqual({ corrective: null, status: 'unresolved' });
    const dependabot = rows.find((m) => m.pr_number === 4)!;
    expect(dependabot).toMatchObject({ bot: true, dependency_bot: true, primary: false, leaderboard_agent: null });
    expect(rows.find((m) => m.pr_number === 2)!).toMatchObject({ leaderboard_agent: 'codex', primary: false });
  });

  it('refuses labels from another definition or as-of', () => {
    const { repoDir } = corpusRepo();
    rewriteCorrective(repoDir, (r) => ({ ...r, envelope: { ...r.envelope, as_of: '2026-11-01T00:00:00.000Z' } }));
    expect(() => measure(repoDir)).toThrow('Label provenance mismatch');
  });

  it('refuses corrective rows that do not match their S2 labels', () => {
    const { repoDir } = corpusRepo();
    rewriteCorrective(repoDir, (r, i) => (i === 0 ? { ...r, base_label_hash: '0'.repeat(64) } : r));
    expect(() => measure(repoDir)).toThrow('Corrective row does not match its S2 label');
  });

  it('refuses an incomplete cohort', () => {
    const { repoDir } = corpusRepo();
    rewriteCorrective(repoDir, (r, i) => (i === 0 ? null : r));
    expect(() => measure(repoDir)).toThrow('Incomplete or duplicate cohort identity');
  });

  it('refuses a resolved label before its horizon has passed', () => {
    const { repoDir } = corpusRepo();
    rewriteCorrective(repoDir, (r) => (r.prUrl.endsWith('/3') && r.horizon_days === 60 ? { ...r, corrective: false } : r));
    expect(() => measure(repoDir)).toThrow('Immature label resolved');
  });
});

describe('agentAtMergeOf', () => {
  const none = { agent: null, unknownReason: 'no_named_signal' } as const;
  const of = (attribution: { agent: string | null; unknownReason: string | null }, leaderboard: string | null = attribution.agent, login: string | null = 'dev') =>
    agentAtMergeOf({ attribution: attribution as never, leaderboard_agent: leaderboard as never, author_login: login, author_type: 'User' });
  it('is agent only when an agent is named and the author is not a dependency bot', () => {
    expect(of({ agent: 'codex', unknownReason: null })).toBe('agent');
    expect(of({ agent: 'codex', unknownReason: null }, null)).toBe('unknown');
    expect(of(none)).toBe('not_agent_signal');
    expect(of(none, null, null)).toBe('unknown');
    expect(of({ agent: 'multiple', unknownReason: null })).toBe('agent');
    expect(of({ agent: null, unknownReason: 'unreliable_marker' })).toBe('unknown');
    expect(of({ agent: null, unknownReason: 'inherited_upstream' })).toBe('unknown');
  });
});

describe('withNamedAgent', () => {
  const scanner = (status: 'agent' | 'unknown', harness: string | null) => ({
    agent: { status, confidence: status === 'agent' ? 1 : null, methods: status === 'agent' ? ['branch_prefix' as const] : [] },
    harness: { id: harness, confidence: harness ? 0.8 : null, methods: harness ? ['branch_prefix' as const] : [] },
    exact_model: { id: null, confidence: null, methods: [], evidence: null },
  });
  const measure = (agent: string | null, signals: string[], confidence: string | null = 'high') =>
    ({ leaderboard_agent: agent, attribution: { agent, signals, confidence } }) as never;

  it('names an agent the scanner missed and marks the PR as an agent PR', () => {
    expect(withNamedAgent(scanner('unknown', null), measure('claude-code', ['co_author_trailer', 'landing_trailer']))).toMatchObject({
      agent: { status: 'agent', methods: ['co_authored_by_trailer', 'commit_signature'] },
      harness: { id: 'claude-code', confidence: 0.8, methods: ['co_authored_by_trailer', 'commit_signature'] },
    });
    expect(withNamedAgent(scanner('agent', null), measure('devin', ['branch_prefix'], 'medium')).harness.confidence).toBe(0.5);
    expect(withNamedAgent(scanner('agent', null), measure('codex', ['coder_route'])).harness.confidence).toBe(1);
  });

  it('drops a scanner name the dataset does not give, and keeps its agent evidence', () => {
    const result = withNamedAgent(scanner('agent', 'openhands'), measure(null, []));
    expect(result.harness).toEqual({ id: null, confidence: null, methods: [] });
    expect(result.agent).toEqual(scanner('agent', 'openhands').agent);
  });
});

describe('targetOf', () => {
  it('maps resolved to mature, unresolved to missing and keeps immature', () => {
    expect(targetOf(30, { corrective: true, status: 'resolved' })).toEqual({ target: 'cr-0.2.0', horizon_days: 30, status: 'mature', positive: true });
    expect(targetOf(30, { corrective: null, status: 'unresolved' })).toMatchObject({ status: 'missing', positive: null });
    expect(targetOf(60, { corrective: null, status: 'immature' })).toMatchObject({ status: 'immature', positive: null });
    expect(targetOf(60, undefined)).toMatchObject({ status: 'missing', positive: null });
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
    expect(out.join('')).toContain('acme/widgets: 3 PRs');
    expect(runCorpusRepoReportCli([...args, '--repo', 'acme/missing'], io, '0.9.0').exitCode).toBe(3);
    expect(err.join('')).toContain('missing enumeration.json');
    expect(runCorpusRepoReportCli(['--repo', REPO], io, '0.9.0').exitCode).toBe(2);
  });
});
