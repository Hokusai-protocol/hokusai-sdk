import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildArbiterSurvivalLabel,
  validateArbiterReportV1,
  validateArbiterReportV2,
  type ArbiterReportV2,
  type HorizonDays,
  type ReportPolicy,
} from '@hokusai/core';
import { completeCandidateFeaturesV1Fixture } from '../../../core/src/fixtures/candidate-features.js';
import type { PrEvidence } from '../corpus/features.js';
import { emitReport, emitReportV2 } from '../report/build.js';
import { DEFAULT_REPORT_POLICY } from '../report/suppression.js';
import {
  FIXTURE_REPO,
  fixtureBundle,
  type FixtureBundleOptions,
} from '../retrospective/scorer-fixtures.js';
import {
  membershipOf,
  scoresFixture,
  type ScoresFixtureRow,
} from '../retrospective/precomputed-fixtures.js';
import type {
  GitRunner,
  MergedPrRef,
  SurvivalLabellerTarget,
} from '../survival-labeller.js';
import {
  RetrospectiveUnavailableError,
  retrospectiveStateConfig,
  runReportScan,
  type RetrospectivePin,
  type RetrospectiveScanResult,
  type RetrospectiveScoresPin,
  type RunReportScanOptions,
  type ScanReportDeps,
} from './scan-report.js';
import { scanConfigHash } from './state.js';
import { ScanUpstreamError } from '../default-deps.js';

// A synthetic repo, a synthetic artifact and synthetic outcomes. The report
// built here is `data_origin: fixture` and its metrics describe nothing real.

const NOW = new Date('2026-04-01T00:00:00Z');
/** Small floors, so a five-PR fixture shows its cells. */
const POLICY: ReportPolicy = {
  ...DEFAULT_REPORT_POLICY,
  min_cell_n: 1,
  min_reworked_for_retrospective: 1,
};

interface FixturePr {
  number: number;
  sha: string;
  mergedAt: string;
  title: string;
  body: string;
}
let dir: string;
let runGit: GitRunner;
const prs: FixturePr[] = [];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'scan-retrospective-'));
  const env = (date: string) => ({
    ...process.env,
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
  const git = (date: string, ...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: env(date),
    }).trim();
  runGit = (args) => {
    const result = spawnSync('git', [...args], {
      cwd: dir,
      encoding: 'utf8',
      env: env(NOW.toISOString()),
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      exitCode: result.status ?? 1,
    };
  };
  const lines = (n: number, tag: string) =>
    Array.from({ length: n }, (_, i) => `${tag} line ${i}`).join('\n') + '\n';
  const land = (
    number: number,
    date: string,
    title: string,
    file: string,
    content: string,
  ) => {
    writeFileSync(join(dir, file), content);
    git(date, 'add', file);
    git(date, 'commit', '-q', '-m', `${title} (#${number})`);
    prs.push({
      number,
      sha: git(date, 'rev-parse', 'HEAD'),
      mergedAt: date,
      title,
      body: 'PRIVATE_BODY',
    });
  };
  git('2026-01-01T00:00:00Z', 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'root.txt'), 'root\n');
  git('2026-01-01T00:00:00Z', 'add', 'root.txt');
  git('2026-01-01T00:00:00Z', 'commit', '-q', '-m', 'root');
  // #1: large, so the fixture model flags it. Reverted five days later by #4.
  land(
    1,
    '2026-01-05T00:00:00Z',
    'PRIVATE_TITLE big change',
    'big.txt',
    lines(400, 'big'),
  );
  // #2: one line, not flagged, never repaired.
  land(2, '2026-01-06T00:00:00Z', 'small change', 'small.txt', 'small\n');
  // #3: large, flagged, never repaired.
  land(
    3,
    '2026-01-07T00:00:00Z',
    'another big change',
    'other.txt',
    lines(500, 'other'),
  );
  // #4: the revert of #1.
  const date = '2026-01-10T00:00:00Z';
  git(date, 'rm', '-q', 'big.txt');
  git(
    date,
    'commit',
    '-q',
    '-m',
    `Revert "PRIVATE_TITLE big change (#1)" (#4)\n\nThis reverts commit ${prs[0]!.sha}.`,
  );
  prs.push({
    number: 4,
    sha: git(date, 'rev-parse', 'HEAD'),
    mergedAt: date,
    title: 'Revert "PRIVATE_TITLE big change (#1)"',
    body: `This reverts commit ${prs[0]!.sha}.`,
  });
  // #5: merged 12 days before the scan, so its 30-day outcome is not known yet.
  land(
    5,
    '2026-03-20T00:00:00Z',
    'recent change',
    'recent.txt',
    lines(450, 'recent'),
  );
}, 60_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const TARGET: SurvivalLabellerTarget = {
  owner: 'example',
  repo: 'repo',
  repoDir: '',
  integrationBranch: 'main',
  integrationMode: 'direct',
};
const target = () => ({ ...TARGET, repoDir: dir });

interface Counters {
  lookups: number;
  labelled: number;
}
function deps(
  counters: Counters = { lookups: 0, labelled: 0 },
  databaseId: number | null = FIXTURE_REPO.database_id,
  now: Date = NOW,
): ScanReportDeps {
  const graphql = (query: string) => {
    const search = {
      issueCount: prs.length,
      pageInfo: { endCursor: null, hasNextPage: false },
      nodes: prs.map((pr) => ({
        number: pr.number,
        url: `https://github.com/example/repo/pull/${pr.number}`,
        mergedAt: pr.mergedAt,
        baseRefName: 'main',
        headRefOid: pr.sha,
        title: pr.title,
        body: pr.body,
        mergeCommit: { oid: pr.sha },
        author: { login: 'PRIVATE_LOGIN', __typename: 'User' },
        labels: { nodes: [] },
        closingIssuesReferences: { nodes: [] },
        commits: { totalCount: 1 },
      })),
    };
    if (query.includes('issueCount }'))
      return { search: { issueCount: prs.length } };
    if (query.includes('search(')) return { search };
    return { repository: {} };
  };
  const capture = (number: number): PrEvidence => {
    const pr = prs.find((item) => item.number === number)!;
    return {
      pr_number: number,
      created_at: '2026-01-02T00:00:00Z',
      merged_at: pr.mergedAt,
      title: pr.title,
      body: pr.body,
      head_ref: 'ordinary',
      reviews: [],
      dismissals: [],
      label_events: [],
      renames: [],
      body_edits: [{ at: '2026-01-02T00:00:00Z', body: pr.body }],
      commits: [
        {
          oid: pr.sha,
          message: pr.title,
          author_name: 'Fixture',
          author_email: 'fixture@example.invalid',
          author_login: 'PRIVATE_LOGIN',
        },
      ],
      history_complete: { title: true, body: true },
    };
  };
  const labeller = {
    runGit,
    github: { getPrMetadata: () => null, listCrossReferences: () => [] },
    now: () => now,
  };
  return {
    runGit,
    now: () => now,
    labeller,
    github: {
      graphql,
      async getRepo() {
        await Promise.resolve();
        return { defaultBranch: 'main', private: false, databaseId };
      },
      async getPullRequest(number) {
        await Promise.resolve();
        counters.lookups++;
        const pr = prs.find((item) => item.number === number);
        return pr
          ? {
              number,
              title: pr.title,
              body: pr.body,
              authorLogin: 'PRIVATE_LOGIN',
              authorType: 'User',
              headRef: 'ordinary',
              headSha: pr.sha,
              labels: [],
              mergedAt: pr.mergedAt,
            }
          : null;
      },
      async listPullCommits() {
        await Promise.resolve();
        return [];
      },
      async getCheckConclusion() {
        await Promise.resolve();
        return null;
      },
    },
    extract: () => completeCandidateFeaturesV1Fixture,
    // A stand-in S2 labeller: survived once the horizon has passed, missing_horizon before.
    label: (
      _target: SurvivalLabellerTarget,
      _deps: unknown,
      ref: MergedPrRef,
      options: { horizons: HorizonDays[] },
    ) => {
      counters.labelled++;
      return options.horizons.map((horizon) => {
        const matured =
          ref.mergedAtEpoch + horizon * 86_400 <=
          Math.floor(now.getTime() / 1000);
        return buildArbiterSurvivalLabel({
          prUrl: ref.prUrl,
          horizon_days: horizon,
          label_provenance: 'harvested',
          line_ranges: [],
          outcome: {
            survived: matured ? true : null,
            survival_ratio: matured ? 1 : null,
            reverted: matured ? false : null,
            undone_by: null,
            followup: matured ? false : null,
            reason_codes: [matured ? 'no_evidence' : 'missing_horizon'],
          },
          envelope: {
            labeller_version: '0.1.0',
            normalization_version: '1.0.0',
            pr_head_sha: ref.headSha ?? ref.mergeSha,
            merge_sha: ref.mergeSha,
            horizon_terminal_sha: ref.mergeSha,
            integration_branch: 'main',
            integration_mode: 'direct',
            computed_at: now.toISOString(),
          },
        });
      });
    },
    evidenceCapture: { capture, captureCi: () => null },
  };
}

const pinOf = (options: FixtureBundleOptions = {}): RetrospectivePin => {
  const bundle = fixtureBundle(options);
  return {
    artifact: bundle.artifact,
    splitManifest: bundle.splitManifest,
    artifact_sha256: bundle.expected.artifact_sha256,
    target: bundle.expected.target,
    horizon_days: bundle.expected.horizon_days,
  };
};
const BASE: RunReportScanOptions = {
  horizons: [30],
  scannerVersion: '1.0.0',
  policy: POLICY,
  lookbackDays: 180,
};

/** Scan to `arbiter_report/v2` bytes, as the CLI does with `--report-v2`. */
async function scanV2(
  pin: RetrospectivePin | RetrospectiveScoresPin | null,
  extra: Partial<RunReportScanOptions> = {},
  scanDeps: ScanReportDeps = deps(),
): Promise<string> {
  let result: RetrospectiveScanResult | undefined;
  const draft = await runReportScan(target(), scanDeps, {
    ...BASE,
    ...extra,
    retrospective: { pin, onResult: (value) => (result = value) },
  });
  return emitReportV2(draft, result!, POLICY);
}
const parse = (bytes: string) => JSON.parse(bytes) as ArbiterReportV2;

describe('report scan with a pinned fixture artifact (fixture-only metrics)', () => {
  it('goes from a repo to a valid arbiter_report/v2', async () => {
    const bytes = await scanV2(pinOf());
    const report = parse(bytes);
    const validated = validateArbiterReportV2(report);
    expect(validated.ok ? [] : validated.errors).toEqual([]);

    expect(report.schema_version).toBe('arbiter_report/v2');
    // A synthetic artifact marks the whole report as fixture data.
    expect(report.data_origin).toBe('fixture');
    expect(report.prs.map((pr) => pr.pr_number)).toEqual([1, 2, 3, 4, 5]);

    const head = report.retrospective.heads[0]!;
    expect(head.artifact_sha256).toBe(pinOf().artifact_sha256);
    expect(head.training).toMatchObject({
      repo_membership: 'excluded',
      split: 'leave_repo_out',
    });

    // Labels came from the scan's own detection: the revert in #4 makes #1 positive.
    const outcome = (n: number) =>
      report.prs.find((pr) => pr.pr_number === n)!.targets;
    const mature = (positive: boolean) => [
      { target: 'cr-0.2.0', horizon_days: 30, status: 'mature', positive },
    ];
    expect(outcome(1)).toEqual(mature(true));
    expect(outcome(2)).toEqual(mature(false));
    expect(outcome(3)).toEqual(mature(false));
    expect(outcome(4)).toEqual(mature(false));
    expect(outcome(5)).toEqual([
      {
        target: 'cr-0.2.0',
        horizon_days: 30,
        status: 'immature',
        positive: null,
      },
    ]);

    // Predictions came from merge-time evidence: the large changes are flagged.
    const flagged = (n: number) =>
      report.prs.find((pr) => pr.pr_number === n)!.predictions[0]!.flagged;
    expect([1, 2, 3, 4, 5].map(flagged)).toEqual([
      true,
      false,
      true,
      true,
      true,
    ]);

    const all = report.retrospective.results.find((r) => r.segment === 'all')!;
    expect(all.counts).toEqual({
      eligible: 5,
      scored: 5,
      evaluable: 4,
      flagged: 4,
      positive: 1,
      tp: 1,
      fp: 2,
      fn: 0,
      tn: 1,
    });
    expect(all.not_evaluable).toEqual([
      { reason: 'horizon_not_mature', count: 1 },
    ]);
    expect(all.status).toBe('shown');
    expect(all.precision).toMatchObject({ n: 3, value: 1 / 3 });
    expect(all.recall).toMatchObject({ n: 1, value: 1 });
    expect(all.flag_rate).toMatchObject({ n: 5, value: 4 / 5 });

    // Nothing private crosses into the report.
    for (const secret of [
      'PRIVATE_TITLE',
      'PRIVATE_BODY',
      'PRIVATE_LOGIN',
      'big.txt',
      ...prs.map((pr) => pr.sha),
    ])
      expect(bytes).not.toContain(secret);
  }, 60_000);

  it('suppresses the same results under the default floors', async () => {
    let result: RetrospectiveScanResult | undefined;
    const draft = await runReportScan(target(), deps(), {
      ...BASE,
      policy: DEFAULT_REPORT_POLICY,
      retrospective: { pin: pinOf(), onResult: (value) => (result = value) },
    });
    const report = parse(emitReportV2(draft, result!));
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.retrospective.results.map((r) => r.status)).toEqual([
      'suppressed',
      'suppressed',
    ]);
    expect(report.eligibility.retrospective).toBe(false);
  }, 60_000);

  it('passes the repository ID to the scorer: a training repo is time-split', async () => {
    const report = parse(
      await scanV2(
        pinOf({
          memberOf: 'training',
          // Cutoffs inside the fixture's history, so #1–#4 are training-era and #5 is not.
          artifact: (a) => {
            a.calibration.fit.labels_observed_by = '2026-02-20T00:00:00Z';
            a.calibration.fit.rows_merged_before = '2026-01-15T00:00:00Z';
          },
        }),
      ),
    );
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.retrospective.heads[0]!.training).toMatchObject({
      repo_membership: 'included',
      split: 'time_split',
    });
    const reason = (n: number) =>
      report.prs.find((pr) => pr.pr_number === n)!.predictions[0]!.reason;
    expect([1, 2, 3, 4].map(reason)).toEqual(
      Array.from({ length: 4 }, () => 'merged_before_split'),
    );
    expect(reason(5)).toBeNull();
  }, 60_000);

  it('fails the scan when the pinned artifact cannot be used', async () => {
    // No repository ID: membership cannot be checked.
    await expect(
      scanV2(pinOf(), {}, deps(undefined, null)),
    ).rejects.toMatchObject({
      name: 'RetrospectiveUnavailableError',
      reasons: ['provenance_invalid'],
      failedChecks: ['repo_identity_missing'],
    });
    // A digest other than the pinned one.
    await expect(
      scanV2({ ...pinOf(), artifact_sha256: 'f'.repeat(64) }),
    ).rejects.toBeInstanceOf(RetrospectiveUnavailableError);
    // A target the artifact was not trained for.
    await expect(
      scanV2({ ...pinOf(), target: 'cr-0.1.0' }),
    ).rejects.toMatchObject({ failedChecks: ['target_mismatch'] });
    // A horizon the report does not declare.
    await expect(scanV2(pinOf(), { horizons: [14, 60] })).rejects.toMatchObject(
      {
        failedChecks: ['horizon_mismatch'],
      },
    );
  }, 60_000);

  it('reports a GitHub failure during outcome labelling as a GitHub failure, not an internal error', async () => {
    // Discovery, evidence and labelling each enumerate the window with the same two searches.
    // Count the searches of a whole scan, then fail one of the last two: the labelling step's.
    let searches = 0;
    const counting = deps();
    const count = counting.github.graphql!;
    counting.github.graphql = (query, variables) => { if (query.includes('search(')) searches++; return count(query, variables); };
    await scanV2(pinOf(), {}, counting);
    expect(searches).toBeGreaterThanOrEqual(6);
    let seen = 0;
    const failing = deps();
    const live = failing.github.graphql!;
    failing.github.graphql = (query, variables) => {
      if (query.includes('search(') && ++seen > searches - 2) throw new ScanUpstreamError('GitHub GraphQL failed');
      return live(query, variables);
    };
    await expect(scanV2(pinOf(), {}, failing)).rejects.toBeInstanceOf(ScanUpstreamError);
  }, 60_000);

  it('without an artifact, v2 carries an unavailable retrospective and no predictions', async () => {
    const report = parse(await scanV2(null));
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.data_origin).toBe('scan');
    expect(report.retrospective).toEqual({
      status: 'unavailable',
      unavailable_reasons: ['no_artifact'],
      heads: [],
      calibrations: [],
      results: [],
      scored_not_reported: null,
    });
    for (const pr of report.prs) {
      expect(pr.predictions).toEqual([]);
      expect(pr.targets).toEqual([]);
    }
  }, 60_000);
});

describe('report scan with v2 off', () => {
  it('returns the same arbiter_report/v1 bytes whether or not an artifact is pinned', async () => {
    const plain = emitReport(
      await runReportScan(target(), deps(), BASE),
      POLICY,
    );
    const pinned = emitReport(
      await runReportScan(target(), deps(), {
        ...BASE,
        retrospective: { pin: pinOf(), onResult: () => {} },
      }),
      POLICY,
    );
    expect(pinned).toBe(plain);
    const report: unknown = JSON.parse(plain);
    expect(validateArbiterReportV1(report).ok).toBe(true);
    expect(plain).toContain('"schema_version": "arbiter_report/v1"');
    expect(plain).not.toMatch(/agent_at_merge|predictions|"targets"/);
  }, 60_000);
});

describe('report scan checkpointing with a pinned artifact', () => {
  const withState = async (
    run: (stateDir: string) => Promise<void>,
  ): Promise<void> => {
    const stateDir = mkdtempSync(join(tmpdir(), 'scan-retrospective-state-'));
    try {
      await run(stateDir);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  };

  it(
    'an incremental scan and a full scan with the same pinned inputs give byte-identical v2 output',
    () =>
      withState(async (stateDir) => {
        const counters = { lookups: 0, labelled: 0 };
        const full = await scanV2(pinOf());
        // The first scan fills the checkpoint; the second reads every PR from it.
        expect(await scanV2(pinOf(), { stateDir }, deps(counters))).toBe(full);
        expect(counters.lookups).toBe(5);
        const cached = readFileSync(join(stateDir, 'prs.jsonl'), 'utf8');
        // The checkpoint holds derived rows only: no scores, outcomes or repair pairs.
        expect(cached).not.toMatch(/"score"|flagged|repair_pair|PRIVATE/);
        expect(await scanV2(pinOf(), { stateDir }, deps(counters))).toBe(full);
        expect(counters.lookups).toBe(5);
        // Scores and outcomes were recomputed, not cached: the report still has them.
        expect(parse(full).retrospective.results[0]!.counts.tp).toBe(1);
      }),
    120_000,
  );

  it(
    'labels that matured since the checkpoint are refreshed, and the output matches a full scan',
    () =>
      withState(async (stateDir) => {
        // An earlier scan, when no PR had reached its 30-day horizon.
        const early = new Date('2026-02-01T00:00:00Z');
        const before = parse(
          await scanV2(
            pinOf(),
            { stateDir },
            deps(undefined, FIXTURE_REPO.database_id, early),
          ),
        );
        expect(before.prs.map((pr) => pr.pr_number)).toEqual([1, 2, 3, 4]);
        // Nothing is a negative yet: the revert is known, the non-reverts are not.
        expect(before.prs.map((pr) => pr.targets[0]!.status)).toEqual([
          'immature',
          'immature',
          'immature',
          'immature',
        ]);
        const counters = { lookups: 0, labelled: 0 };
        const incremental = await scanV2(pinOf(), { stateDir }, deps(counters));
        // Only the new PR was fetched; the four cached ones were relabelled.
        expect(counters.lookups).toBe(1);
        expect(incremental).toBe(await scanV2(pinOf()));
      }),
    120_000,
  );

  it(
    'a label cached as mature keeps its hash; nothing else differs from a full scan',
    () =>
      withState(async (stateDir) => {
        // Existing v1 behaviour: a mature label is not recomputed, so its
        // label_hash (which covers computed_at) is the earlier scan's.
        const early = new Date('2026-03-25T00:00:00Z');
        await scanV2(
          pinOf(),
          { stateDir },
          deps(undefined, FIXTURE_REPO.database_id, early),
        );
        const strip = (bytes: string) =>
          bytes.replace(/"label_hash": "[0-9a-f]{64}"/g, '"label_hash": "-"');
        const incremental = await scanV2(pinOf(), { stateDir });
        const full = await scanV2(pinOf());
        expect(strip(incremental)).toBe(strip(full));
        // The retrospective itself is byte-identical.
        expect(JSON.stringify(parse(incremental).retrospective)).toBe(
          JSON.stringify(parse(full).retrospective),
        );
      }),
    120_000,
  );

  it('invalidates the checkpoint when the pinned artifact changes', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'scan-retrospective-state-'));
    try {
      const diagnostics: string[] = [];
      const withLog = (): ScanReportDeps => ({
        ...deps(),
        onDiagnostic: (line) => diagnostics.push(line),
      });
      const invalidated = () =>
        diagnostics.filter((line) => line.includes('cache invalidated')).length;
      await scanV2(pinOf(), { stateDir }, withLog());
      await scanV2(pinOf(), { stateDir }, withLog());
      expect(invalidated()).toBe(0);
      // Another artifact: same model, another threshold.
      const other = pinOf({
        artifact: (a) => {
          a.calibration.threshold.value = 0.9;
        },
      });
      const changed = await scanV2(other, { stateDir }, withLog());
      expect(invalidated()).toBe(1);
      expect(changed).toBe(await scanV2(other));
      // Dropping the pin changes the scan's inputs too.
      await runReportScan(target(), withLog(), { ...BASE, stateDir });
      expect(invalidated()).toBe(2);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('hashes the artifact digest and the feature, target and split versions into the scan state', () => {
    const base = {
      artifact_sha256: 'a'.repeat(64),
      feature_contract: { id: 'rr-merge-features', version: '1.0.0' },
      target: 'cr-0.2.0',
      horizon_days: 30 as const,
      training: {
        split: 'leave_repo_out' as const,
        split_manifest_sha256: 'b'.repeat(64),
        dataset_version: '1.0.0',
      },
    };
    type Head = Parameters<typeof retrospectiveStateConfig>[0];
    const hash = (over: object, training: object = {}) =>
      scanConfigHash(
        retrospectiveStateConfig({
          ...base,
          ...over,
          training: { ...base.training, ...training },
        } as unknown as Head),
      );
    const variants = [
      hash({}),
      hash({ artifact_sha256: 'c'.repeat(64) }),
      hash({ feature_contract: { id: 'rr-merge-features', version: '1.1.0' } }),
      hash({ target: 'cr-0.1.0' }),
      hash({ horizon_days: 60 }),
      hash({}, { split: 'time_split' }),
      hash({}, { split_manifest_sha256: 'd'.repeat(64) }),
      hash({}, { dataset_version: '2.0.0' }),
      hash({}, { dataset_sha256: 'e'.repeat(64) }),
    ];
    expect(new Set(variants).size).toBe(variants.length);
    expect(hash({})).toBe(variants[0]);
  });
});

// Synthetic scores in the data pipeline's `rework_risk_scores` shape (HOK-3552).
// The repo and its outcomes are the fixture above; no number here is a real result.
describe('report scan with a pinned scores file (synthetic scores)', () => {
  const OUTSIDE = membershipOf('corpus/one', 'corpus/two');
  /** #1 and #3 score high, #4 sits exactly on the threshold, #5 is recent. */
  const rows = (over: Record<number, Partial<ScoresFixtureRow>> = {}) =>
    prs.map(
      (pr): ScoresFixtureRow => ({
        pr_number: pr.number,
        merge_sha: pr.sha,
        as_of: pr.mergedAt,
        probability: { 1: 0.9, 2: 0.1, 3: 0.7, 4: 0.5, 5: 0.2 }[pr.number]!,
        ...over[pr.number],
      }),
    );
  const pinOfScores = (
    over: Record<number, Partial<ScoresFixtureRow>> = {},
    edit?: Parameters<typeof scoresFixture>[2],
    membership: RetrospectiveScoresPin['membership'] = OUTSIDE,
  ): RetrospectiveScoresPin => ({
    ...scoresFixture('example/repo', rows(over), edit),
    membership,
  });
  const failure = async (pin: RetrospectiveScoresPin) => {
    try {
      await scanV2(pin);
    } catch (error) {
      return error;
    }
    return null;
  };

  it('goes from a repo and its scores to a valid arbiter_report/v2 with full provenance', async () => {
    const pin = pinOfScores();
    const bytes = await scanV2(pin);
    const report = parse(bytes);
    const validated = validateArbiterReportV2(report);
    expect(validated.ok ? [] : validated.errors).toEqual([]);
    expect(report.data_origin).toBe('scan');

    // The payload names the model, the reader and where the reader's knowledge ends.
    const head = report.retrospective.heads[0]!;
    expect(head).toMatchObject({
      head_id: 'rework-risk',
      head_version: '0.2.0',
      reader: { model: 'fixture-reader', knowledge_cutoff: '2026-01-06' },
      training: { repo_membership: 'excluded', split: 'leave_repo_out' },
    });

    // Flags follow the stored threshold; a score exactly on it is flagged.
    const flagged = (n: number) =>
      report.prs.find((pr) => pr.pr_number === n)!.predictions[0]!.flagged;
    expect([1, 2, 3, 4, 5].map(flagged)).toEqual([
      true,
      false,
      true,
      true,
      false,
    ]);

    const result = (period: string) =>
      report.retrospective.results.find(
        (r) => r.segment === 'all' && r.period === period,
      )!;
    // All PRs: #1 was reverted and flagged. #5's outcome is not known yet.
    expect(result('all').counts).toEqual({
      eligible: 5,
      scored: 5,
      evaluable: 4,
      flagged: 3,
      positive: 1,
      tp: 1,
      fp: 2,
      fn: 0,
      tn: 1,
    });
    expect(result('all').precision).toMatchObject({ n: 3, value: 1 / 3 });
    expect(result('all').recall).toMatchObject({ n: 1, value: 1 });
    expect(result('all').flag_rate).toMatchObject({ n: 5, value: 3 / 5 });
    // The base rate: 1 of the 4 PRs with a known outcome was reverted or repaired.
    expect(result('all').base_rate).toMatchObject({ n: 4, value: 1 / 4 });
    // After the reader's cutoff (2026-01-06): only #3, #4 and #5. The reverted PR is not among them.
    expect(result('after_reader_cutoff').counts).toEqual({
      eligible: 3,
      scored: 3,
      evaluable: 2,
      flagged: 2,
      positive: 0,
      tp: 0,
      fp: 2,
      fn: 0,
      tn: 0,
    });
    expect(
      report.retrospective.results.map((r) => [r.segment, r.period]),
    ).toEqual([
      ['all', 'all'],
      ['agent_attributed', 'all'],
      ['all', 'after_reader_cutoff'],
      ['agent_attributed', 'after_reader_cutoff'],
    ]);

    // No title, body, login, path or commit SHA crosses into the payload.
    for (const secret of [
      'PRIVATE_TITLE',
      'PRIVATE_BODY',
      'PRIVATE_LOGIN',
      'big.txt',
      ...prs.map((pr) => pr.sha),
    ])
      expect(bytes).not.toContain(secret);
    // A second scan from the same scores reproduces the report byte for byte.
    expect(await scanV2(pin)).toBe(bytes);
  }, 120_000);

  it('emits the suppressed state for a repo under the default floors', async () => {
    let result: RetrospectiveScanResult | undefined;
    const draft = await runReportScan(target(), deps(), {
      ...BASE,
      policy: DEFAULT_REPORT_POLICY,
      retrospective: {
        pin: pinOfScores(),
        onResult: (value) => (result = value),
      },
    });
    const report = parse(emitReportV2(draft, result!));
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.retrospective.status).toBe('available');
    expect(report.retrospective.results).toHaveLength(4);
    for (const r of report.retrospective.results) {
      expect(r.status).toBe('suppressed');
      for (const cell of [r.precision, r.recall, r.flag_rate, r.base_rate])
        expect(cell).toMatchObject({ suppressed: true, value: null });
    }
    expect(report.eligibility.retrospective).toBe(false);
    expect(report.eligibility.reasons).toContain('reworked_below_floor');
  }, 60_000);

  it('fails the scan on a score built with information from after the merge', async () => {
    // #2's score claims an as-of one day after #2 merged.
    const error = await failure(
      pinOfScores({ 2: { as_of: '2026-01-07T00:00:00Z' } }),
    );
    expect(error).toBeInstanceOf(RetrospectiveUnavailableError);
    expect((error as RetrospectiveUnavailableError).failedChecks).toEqual([
      'scores_after_merge',
    ]);
  }, 60_000);

  it('fails the scan when a training or held-out repo is reported as unseen', async () => {
    const error = await failure(
      pinOfScores({}, undefined, membershipOf('example/repo')),
    );
    expect(error).toBeInstanceOf(RetrospectiveUnavailableError);
    expect((error as RetrospectiveUnavailableError).failedChecks).toEqual([
      'repo_in_training_or_holdout',
    ]);
    const unknown = await failure(pinOfScores({}, undefined, null));
    expect((unknown as RetrospectiveUnavailableError).failedChecks).toEqual([
      'membership_unverifiable',
    ]);
  });

  it('fails the scan on an incomplete scores file or one for another repo', async () => {
    const incomplete = await failure(
      pinOfScores({}, (v) => {
        v.header.complete = false;
      }),
    );
    expect((incomplete as RetrospectiveUnavailableError).failedChecks).toEqual([
      'scores_incomplete',
    ]);
    const other = await failure(
      pinOfScores({}, (v) => {
        v.header.repo = 'other/repo';
      }),
    );
    expect((other as RetrospectiveUnavailableError).failedChecks).toEqual([
      'scores_repo_mismatch',
    ]);
  });

  it('leaves a PR with no reader answer unscored, and counts it nowhere else', async () => {
    const report = parse(
      await scanV2(pinOfScores({ 3: { model_answer_obtained: false } })),
    );
    expect(validateArbiterReportV2(report).ok).toBe(true);
    expect(report.prs.find((pr) => pr.pr_number === 3)!.predictions[0]).toEqual(
      {
        calibration_ref: 'portable',
        status: 'not_scored',
        reason: 'missing_merge_time_inputs',
        score: null,
        flagged: null,
      },
    );
    const all = report.retrospective.results[0]!;
    expect(all.counts).toMatchObject({ eligible: 5, scored: 4, flagged: 2 });
    expect(all.not_scored).toEqual([
      { reason: 'missing_merge_time_inputs', count: 1 },
    ]);
  }, 60_000);

  it('hashes the scores file into the scan state', () => {
    type Head = Parameters<typeof retrospectiveStateConfig>[0];
    const head = {
      feature_contract: { id: 'rr-merge-features', version: '1.0.0' },
      training: {},
    } as unknown as Head;
    const hash = (sha: string | null) =>
      scanConfigHash(retrospectiveStateConfig(head, sha));
    expect(
      new Set([hash(null), hash('a'.repeat(64)), hash('b'.repeat(64))]).size,
    ).toBe(3);
  });
});
