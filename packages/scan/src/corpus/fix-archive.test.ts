import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GitRunner } from '../survival-labeller.js';
import type { CorpusPrRecord } from './enumerate.js';
import { resolveFixEvidence } from './fix-archive.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
const day = (d: number) =>
  new Date(`2026-08-${String(d).padStart(2, '0')}T00:00:00Z`);
const hash = (n: number) => n.toString(16).repeat(40);
const available = [
  { day: 1, sha: hash(1) },
  { day: 4, sha: hash(2) },
  { day: 11, sha: hash(3) },
  { day: 18, sha: hash(4) },
];
const runner =
  (commits = available): GitRunner =>
  () => ({
    exitCode: 0,
    stderr: '',
    stdout: [...commits]
      .reverse()
      .map((c) => `${c.sha} ${day(c.day).getTime() / 1000}`)
      .join('\n'),
  });
function fix(
  pr: number,
  merged: number,
  merge: string = hash(pr),
): CorpusPrRecord {
  return {
    repo: 'org/repo',
    pr_number: pr,
    pr_url: `https://github.com/org/repo/pull/${pr}`,
    merged_at: day(merged).toISOString(),
    base_ref: 'main',
    head_sha: merge,
    merge_sha: merge,
    base_sha: hash(pr - 1),
    landed_sha: merge,
    member_commits: 1,
    landed_by: 'squash',
    batched: false,
    relanded_merge_shas: [],
    author_login: 'dev',
    author_type: 'User',
    labels: [],
    closing_issues: [],
    title: 'Fix',
    body: '',
  };
}
const all = [fix(2, 4), fix(3, 11), fix(4, 18)];

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fix-archive-'));
  dirs.push(dir);
  return dir;
}
function workspace(destination = temp()) {
  const enumerate = vi.fn((from: Date, until: Date) =>
    all.filter(
      (r) =>
        Date.parse(r.merged_at) >= from.getTime() &&
        Date.parse(r.merged_at) < until.getTime(),
    ),
  );
  const config = {
    repo: 'org/repo',
    branch: 'main',
    defaultBranchNames: ['main'],
    from: day(3),
    until: day(15),
    destination,
    runGit: runner(),
    enumerate,
  };
  return { config, enumerate };
}

describe('verified fix evidence reuse', () => {
  it('keeps verified output on the same window and only fetches the suffix when the cutoff advances', () => {
    const { config, enumerate } = workspace();
    const first = resolveFixEvidence(config);
    expect(first.records).toEqual(all.slice(0, 2));
    expect(first.reuse).toMatchObject({ reused: 0, enumerated: 2 });
    expect(enumerate).toHaveBeenCalledExactlyOnceWith(day(3), day(15));
    enumerate.mockClear();
    const rerun = resolveFixEvidence(config);
    expect(rerun.records).toEqual(first.records);
    expect(rerun.reuse).toMatchObject({
      reused: 2,
      enumerated: 0,
      enumerated_windows: [],
    });
    expect(enumerate).not.toHaveBeenCalled();
    const advanced = resolveFixEvidence({ ...config, until: day(21) });
    expect(advanced.records).toEqual(all);
    expect(advanced.reuse).toMatchObject({ reused: 2, enumerated: 1 });
    expect(enumerate).toHaveBeenCalledExactlyOnceWith(day(15), day(21));
  });

  it('clips an explicit archive to the half-open current window', () => {
    const archived = workspace();
    resolveFixEvidence({ ...archived.config, until: day(21) });
    const { config, enumerate } = workspace();
    const result = resolveFixEvidence({
      ...config,
      from: day(4),
      until: day(18),
      archive: { dir: archived.config.destination, runGit: runner() },
    });
    expect(result.records).toEqual(all.slice(0, 2));
    expect(result.reuse).toMatchObject({ reused: 2, enumerated: 0 });
    expect(enumerate).not.toHaveBeenCalled();
  });

  it('refreshes corrupt captures and branch history changes instead of silently using them', () => {
    const { config, enumerate } = workspace();
    resolveFixEvidence(config);
    const path = join(config.destination, 'fix-prs.jsonl');
    writeFileSync(path, readFileSync(path, 'utf8').replace('Fix', 'Changed'));
    const corrupt = resolveFixEvidence(config);
    expect(corrupt.reuse).toMatchObject({
      reused: 0,
      rejections: ['invalid_archive'],
    });
    enumerate.mockClear();

    const changed = runner(
      available.map((c) => ({ ...c, sha: c.day === 11 ? hash(7) : c.sha })),
    );
    expect(
      resolveFixEvidence({ ...config, runGit: changed }).reuse,
    ).toMatchObject({ reused: 0, rejections: ['incompatible_history'] });
    expect(enumerate).toHaveBeenCalledExactlyOnceWith(day(3), day(15));
  });

  it('verifies a legacy archive using its successful capture receipt and Git history', () => {
    const source = temp();
    writeFileSync(
      join(source, 'fix-prs.jsonl'),
      all.map((r) => JSON.stringify(r)).join('\n') + '\n',
    );
    writeFileSync(
      join(source, 'enumeration.json'),
      JSON.stringify({
        repo: 'org/repo',
        branch: 'main',
        window: { until: day(3).toISOString() },
        prs: 7,
      }),
    );
    const summary = {
      repo: 'org/repo',
      originals: 7,
      later_prs: all.length,
      as_of: day(21).toISOString(),
      failed_pairs: 0,
      szz: { failed: 0 },
    };
    writeFileSync(
      join(source, 'corrective.summary.json'),
      JSON.stringify(summary),
    );

    const { config, enumerate } = workspace();
    const archive = { dir: source, runGit: runner() };
    const used = resolveFixEvidence({ ...config, archive });
    expect(used.records).toEqual(all.slice(0, 2));
    expect(used.reuse).toMatchObject({ reused: 2, enumerated: 0 });
    expect(enumerate).not.toHaveBeenCalled();

    const fresh = workspace();
    const rewrite = runner(
      available.map((c) => ({ ...c, sha: c.day === 11 ? hash(7) : c.sha })),
    );
    const skipped = resolveFixEvidence({
      ...fresh.config,
      archive: { dir: source, runGit: rewrite },
    });
    expect(skipped.reuse).toMatchObject({
      reused: 0,
      rejections: ['missing_archive', 'incompatible_history'],
    });
    expect(fresh.enumerate).toHaveBeenCalledExactlyOnceWith(day(3), day(15));

    const later = workspace();
    const advanced = resolveFixEvidence({ ...later.config, until: day(20), archive });
    expect(advanced.records).toEqual(all);
    expect(advanced.reuse).toMatchObject({ reused: 2, enumerated: 1 });
    expect(later.enumerate).toHaveBeenCalledExactlyOnceWith(day(18), day(20));
  });
});
