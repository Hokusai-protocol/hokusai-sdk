import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildArbiterSurvivalLabel } from '@hokusai/core';
import {
  SURVIVAL_LABELLER_VERSION,
  SURVIVAL_NORMALIZATION_VERSION,
  type CrossReference,
} from '../survival-labeller.js';
import type { CorpusPrRecord } from './enumerate.js';
import { toMergedPrRef } from './label.js';
import {
  archiveFileHash,
  planLabelReuse,
  readLabelArchive,
} from './label-archive.js';

const base = 'f'.repeat(40),
  merge = 'a'.repeat(40),
  tip = 'b'.repeat(40);
const asOf = new Date('2026-10-01T00:00:00Z');
const owner = 'org',
  repo = 'repo',
  integrationBranch = 'main';
const target = { owner, repo, integrationBranch };
const record: CorpusPrRecord = {
  repo: 'org/repo',
  pr_number: 1,
  pr_url: 'https://github.com/org/repo/pull/1',
  merged_at: '2026-07-23T00:00:00Z',
  base_ref: 'main',
  base_sha: base,
  merge_sha: merge,
  landed_sha: merge,
  head_sha: null,
  member_commits: 1,
  landed_by: 'squash',
  batched: false,
  relanded_merge_shas: [],
  author_login: 'person',
  author_type: 'User',
  labels: [],
  closing_issues: [],
  title: 'Add fixtures',
  body: '',
};
const prior = (followup = false) =>
  buildArbiterSurvivalLabel({
    prUrl: record.pr_url,
    horizon_days: 14,
    label_provenance: 'harvested',
    line_ranges: [],
    outcome: {
      survived: !followup,
      survival_ratio: 1,
      reverted: false,
      undone_by: null,
      followup,
      reason_codes: followup ? ['linked_issue_or_pr'] : ['no_evidence'],
    },
    envelope: {
      labeller_version: SURVIVAL_LABELLER_VERSION,
      normalization_version: SURVIVAL_NORMALIZATION_VERSION,
      integration_mode: 'direct',
      integration_branch: 'main',
      pr_head_sha: merge,
      merge_sha: merge,
      horizon_terminal_sha: tip,
      computed_at: '2026-10-20T00:00:00.000Z',
    },
  });
const emptyRefs = new Map<number, CrossReference[]>([[1, []]]);
const ref: CrossReference = {
  createdAtEpoch: Date.parse('2026-07-24T00:00:00Z') / 1000,
  url: 'https://github.com/org/repo/issues/1',
  sourceAuthorLogin: 'person',
  sourceAuthorType: 'User',
  sourceBaseRef: null,
};
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function attempt(
  options: {
    current?: CorpusPrRecord[];
    archived?: CorpusPrRecord[];
    labels?: ReturnType<typeof prior>[];
    currentRefs?: ReadonlyMap<number, CrossReference[]>;
    oldRefs?: ReadonlyMap<number, CrossReference[]>;
    horizonTip?: string | null;
    clock?: Date;
  } = {},
) {
  const current = options.current ?? [record];
  const replay = planLabelReuse(
    target,
    options.clock ?? asOf,
    current,
    options.currentRefs ?? emptyRefs,
    {
      records: options.archived ?? [record],
      labels: options.labels ?? [prior()],
      refs: options.oldRefs ?? emptyRefs,
    },
  );
  const all = current.map(toMergedPrRef);
  const selected = replay.select(
    all[0]!,
    14,
    options.horizonTip === undefined ? tip : options.horizonTip,
    all,
  );
  return { selected, stats: replay.stats };
}

describe('verified S2 archive reuse', () => {
  it('keeps the original computed timestamp after confirming a mature horizon and fixed inputs', () => {
    const { selected, stats } = attempt();
    expect(selected).toEqual(prior());
    expect(stats).toMatchObject({
      reused: 1,
      archive_computed_at_min: prior().envelope.computed_at,
      recompute: {},
    });
  });

  it.each([
    [{ base_sha: 'd'.repeat(40) }, 'pr_changed'],
    [{ landed_sha: 'd'.repeat(40) }, 'pr_changed'],
    [{ head_sha: 'd'.repeat(40) }, 'pr_changed'],
  ] as const)('refuses a changed PR input %o', (change, reason) => {
    const result = attempt({ current: [{ ...record, ...change }] });
    expect(result.selected).toBeUndefined();
    expect(result.stats.recompute).toEqual({ [reason]: 1 });
  });

  it('checks branch, code versions and terminal even when the PR itself is unchanged', () => {
    const changed = prior();
    changed.envelope.normalization_version = '0.0.0';
    expect(attempt({ labels: [changed] }).stats.recompute).toEqual({
      versions_changed: 1,
    });
    changed.envelope.normalization_version = SURVIVAL_NORMALIZATION_VERSION;
    changed.envelope.integration_branch = 'other';
    expect(attempt({ labels: [changed] }).stats.recompute).toEqual({
      versions_changed: 1,
    });
    expect(attempt({ horizonTip: merge }).stats.recompute).toEqual({
      terminal_changed: 1,
    });
  });

  it('makes an immature horizon at the requested cutoff or archival cutoff compute afresh', () => {
    const early = new Date('2026-07-25T00:00:00Z');
    expect(attempt({ clock: early }).stats.recompute).toEqual({ immature: 1 });
    const unobserved = prior();
    unobserved.envelope.computed_at = early.toISOString();
    expect(attempt({ labels: [unobserved] }).stats.recompute).toEqual({
      immature: 1,
    });
  });

  it('checks historical reference availability and the relevant observation window', () => {
    const follow = new Map([[1, [ref]]]);
    expect(
      attempt({ labels: [prior(true)], oldRefs: follow, currentRefs: follow })
        .selected,
    ).toEqual(prior(true));
    expect(
      attempt({ labels: [prior(true)], oldRefs: follow }).stats.recompute,
    ).toEqual({ followup_changed_or_missing: 1 });
    expect(attempt({ oldRefs: new Map() }).stats.recompute).toEqual({
      followup_changed_or_missing: 1,
    });
    const lateRef = {
      ...ref,
      createdAtEpoch: Date.parse('2026-08-25T00:00:00Z') / 1000,
    };
    expect(
      attempt({ currentRefs: new Map([[1, [lateRef]]]) }).selected,
    ).toEqual(prior());
  });

  it('detects redispatch added by an expanded enumeration without comparing unrelated PRs', () => {
    const original = { ...record, title: 'Fix ABC-123' };
    const later = {
      ...record,
      pr_number: 2,
      pr_url: 'https://github.com/org/repo/pull/2',
      merge_sha: tip,
      merged_at: '2026-07-26T00:00:00Z',
      title: 'Retry ABC-123',
    };
    expect(
      attempt({ current: [original, later], archived: [original] }).stats
        .recompute,
    ).toEqual({ redispatch_changed: 1 });
    expect(
      attempt({
        current: [original, { ...later, title: 'Unrelated' }],
        archived: [original],
      }).selected,
    ).toEqual(prior());
  });

  it('reports conflicts in an archive rather than choosing the last occurrence', () => {
    expect(attempt({ labels: [prior(), prior()] }).stats.recompute).toEqual({
      label_missing: 1,
    });
  });

  it('rejects tampered S2 files using the snapshot commitment', () => {
    const dir = mkdtempSync(join(tmpdir(), 's2-archive-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'graphql'));
    writeFileSync(join(dir, 'prs.jsonl'), JSON.stringify(record) + '\n');
    writeFileSync(join(dir, 's2.jsonl.gz'), 'receipt input');
    writeFileSync(
      join(dir, 'enumeration.json'),
      JSON.stringify({ repo: record.repo, branch: 'main', prs: 1 }),
    );
    writeFileSync(
      join(dir, 's2.summary.json'),
      JSON.stringify({
        repo: record.repo,
        prs: 1,
        rows: 1,
        failed_prs: 0,
        s2_sha256: archiveFileHash(join(dir, 's2.jsonl.gz')),
      }),
    );
    expect(
      readLabelArchive(dir, record.repo, 'main', [record], () => [prior()])
        ?.archive.labels,
    ).toEqual([prior()]);
    writeFileSync(join(dir, 's2.jsonl.gz'), 'changed');
    expect(() =>
      readLabelArchive(dir, record.repo, 'main', [record], () => [prior()]),
    ).toThrow('checksum');
  });
});
