import { describe, expect, it } from 'vitest';
import {
  buildArbiterSurvivalLabel,
  validateArbiterReportV2,
  type ArbiterSurvivalLabelV1,
  type PrRowV2,
  type RepairPairV1,
  type ReportCell,
  type ReportPolicy,
  type RetrospectiveResultV2,
} from '@hokusai/core';
import { repairPairFixture } from '../../../core/src/fixtures/arbiter-corrective-rework.js';
import { reportDraftFixtures } from '../../../core/src/fixtures/arbiter-report.js';
import type { MergeEvidenceRow } from '../orchestrate/merge-evidence.js';
import { canonicalJson } from '../report/build.js';
import {
  DEFAULT_REPORT_POLICY,
  applyReportSuppression,
} from '../report/suppression.js';
import {
  buildRetrospective,
  composeReportV2,
  deriveRetrospectiveTarget,
  s2BaseFromLabel,
  type BuildRetrospectiveInput,
  type RetrospectiveBuild,
  type RetrospectiveCohortPr,
  type RetrospectiveLabelInputs,
  type RetrospectiveS2Base,
} from './results.js';
import {
  fixtureBundle,
  fixtureEvidenceRow,
  fixtureMergeSha,
} from './scorer-fixtures.js';
import { scoreRetrospective, type RetrospectiveScoringOk } from './scorer.js';

// Everything in this file is synthetic: a fixture artifact, made-up evidence
// and made-up outcomes. The metrics below describe nothing real.

type Agent = PrRowV2['agent_at_merge'];
interface Spec {
  /** `yes`/`no`: scored, flagged or not. `not_scored`: an input is missing. `bot`: a dependency bot. */
  flag: 'yes' | 'no' | 'not_scored' | 'bot';
  agent: Agent;
  /** `pos`: repaired within the horizon. `neg`: not. `immature`: horizon not reached. `missing`: no label. */
  outcome: 'pos' | 'neg' | 'immature' | 'missing';
}
const times = (n: number, spec: Spec): Spec[] =>
  Array.from({ length: n }, () => spec);
const MERGED_AT = '2026-08-01T00:00:00Z';
const ENVELOPE: RetrospectiveLabelInputs['envelope'] = {
  labeller_version: '1.0.0',
  integration_branch: 'main',
  as_of: '2026-10-01T00:00:00Z',
  computed_at: '2026-10-01T00:00:00Z',
};
const prUrl = (n: number) => `https://github.com/example/repo/pull/${n}`;

function s2Label(
  n: number,
  outcome: 'present' | 'missing_horizon' | 'inaccessible_history',
  computedAt = '2026-10-01T00:00:00Z',
): RetrospectiveS2Base {
  const present = outcome === 'present';
  // Built as a full S2 row, then reduced to what the scan keeps.
  return s2BaseFromLabel(fullS2Label(n, present, outcome, computedAt))!;
}
function fullS2Label(
  n: number,
  present: boolean,
  outcome: 'present' | 'missing_horizon' | 'inaccessible_history',
  computedAt: string,
): ArbiterSurvivalLabelV1 {
  return buildArbiterSurvivalLabel({
    prUrl: prUrl(n),
    horizon_days: 30,
    label_provenance: 'harvested',
    line_ranges: [],
    outcome: {
      survived: present ? true : null,
      survival_ratio: present ? 1 : null,
      reverted: present ? false : null,
      undone_by: null,
      followup: present ? false : null,
      reason_codes: [outcome === 'present' ? 'no_evidence' : outcome],
    },
    envelope: {
      labeller_version: '0.1.0',
      normalization_version: '1.0.0',
      pr_head_sha: 'a'.repeat(40),
      merge_sha: fixtureMergeSha(n),
      horizon_terminal_sha: 'd'.repeat(40),
      integration_branch: 'main',
      integration_mode: 'direct',
      computed_at: computedAt,
    },
  });
}
/** An accepted repair pair against PR `n`, its fix merged `lagDays` later. */
const repairPair = (
  n: number,
  proxy: RepairPairV1['proxy'] = 'revert',
  lagDays = 3,
): RepairPairV1 => ({
  ...repairPairFixture,
  candidate_id: `${proxy}-${n}`.padEnd(64, '0'),
  original: {
    pr_url: prUrl(n),
    merge_sha: fixtureMergeSha(n),
    merged_at: MERGED_AT,
  },
  lag_seconds: lagDays * 86_400,
  proxy,
});

interface Scenario {
  input: BuildRetrospectiveInput;
  build: RetrospectiveBuild;
}
function scenario(
  specs: readonly Spec[],
  policy: ReportPolicy = DEFAULT_REPORT_POLICY,
): Scenario {
  const prs: RetrospectiveCohortPr[] = [];
  const evidence: MergeEvidenceRow[] = [];
  const s2Labels: RetrospectiveS2Base[] = [];
  const repairPairs: RepairPairV1[] = [];
  specs.forEach((spec, i) => {
    const n = i + 1;
    prs.push({
      pr_number: n,
      merge_sha: fixtureMergeSha(n),
      merged_at: MERGED_AT,
    });
    // With the fixture model, 1000 touched lines scores above 0.5 and none scores below it.
    evidence.push({
      ...fixtureEvidenceRow(n, {
        'feature.shape.loc_touched':
          spec.flag === 'not_scored' ? null : spec.flag === 'yes' ? 1000 : 0,
        'feature.process.review_count': 0,
        'feature.shape.tests_changed': false,
        'feature.history.newest_file_age_days': 0,
        'segment.author.dependency_bot': spec.flag === 'bot',
      }),
      agent_at_merge: spec.agent,
    });
    if (spec.outcome === 'immature')
      s2Labels.push(s2Label(n, 'missing_horizon'));
    else if (spec.outcome !== 'missing') s2Labels.push(s2Label(n, 'present'));
    if (spec.outcome === 'pos') repairPairs.push(repairPair(n));
  });
  const input: BuildRetrospectiveInput = {
    scoring: scoreRetrospective({ ...fixtureBundle(), prs, evidence }),
    prs,
    evidence,
    labels: { s2Labels, repairPairs, envelope: ENVELOPE },
    policy,
    dataOrigin: 'fixture',
    horizons: [30],
  };
  return { input, build: buildRetrospective(input) };
}
const result = (
  build: RetrospectiveBuild,
  segment: RetrospectiveResultV2['segment'],
) => build.retrospective.results.find((r) => r.segment === segment)!;
const cells = (r: RetrospectiveResultV2): ReportCell[] => [
  r.precision,
  r.recall,
  r.flag_rate,
];
const shownCell = (n: number, value: number, low: number, high: number) => ({
  basis: 'out_of_sample_prediction',
  n,
  value,
  ci: { low, high, level: 0.95 },
  suppressed: false,
  suppression_reasons: [],
});
const hiddenCell = (n: number, reasons: string[]) => ({
  basis: 'out_of_sample_prediction',
  n,
  value: null,
  ci: null,
  suppressed: true,
  suppression_reasons: reasons,
});

// 100 PRs, counted by hand. Each line is one group.
const HAND_COUNTED: Spec[] = [
  // Flagged and later repaired: 24 true positives, 15 by agents.
  ...times(15, { flag: 'yes', agent: 'agent', outcome: 'pos' }),
  ...times(9, { flag: 'yes', agent: 'not_agent_signal', outcome: 'pos' }),
  // Flagged, not repaired: 6 false positives, 4 by agents.
  ...times(4, { flag: 'yes', agent: 'agent', outcome: 'neg' }),
  ...times(2, { flag: 'yes', agent: 'unknown', outcome: 'neg' }),
  // Not flagged, later repaired: 8 false negatives, 7 by agents.
  ...times(7, { flag: 'no', agent: 'agent', outcome: 'pos' }),
  ...times(1, { flag: 'no', agent: 'not_agent_signal', outcome: 'pos' }),
  // Not flagged, not repaired: 53 true negatives, 20 by agents.
  ...times(20, { flag: 'no', agent: 'agent', outcome: 'neg' }),
  ...times(30, { flag: 'no', agent: 'not_agent_signal', outcome: 'neg' }),
  ...times(3, { flag: 'no', agent: 'unknown', outcome: 'neg' }),
  // Scored, but the horizon has not passed: 5, of which 3 flagged (2 by agents).
  ...times(2, { flag: 'yes', agent: 'agent', outcome: 'immature' }),
  ...times(1, { flag: 'yes', agent: 'unknown', outcome: 'immature' }),
  ...times(2, { flag: 'no', agent: 'not_agent_signal', outcome: 'immature' }),
  // Scored, no label at all: 1, by an agent.
  ...times(1, { flag: 'no', agent: 'agent', outcome: 'missing' }),
  // In the cohort but not scored: 2, 1 by an agent.
  ...times(1, { flag: 'not_scored', agent: 'agent', outcome: 'neg' }),
  ...times(1, {
    flag: 'not_scored',
    agent: 'not_agent_signal',
    outcome: 'neg',
  }),
  // Outside the cohort: 1 dependency bot.
  ...times(1, { flag: 'bot', agent: 'unknown', outcome: 'neg' }),
];

describe('retrospective results: hand-counted fixture (fixture-only metrics)', () => {
  const { build } = scenario(HAND_COUNTED);

  it('reproduces every count, denominator, value and interval for all PRs', () => {
    expect(result(build, 'all')).toEqual({
      target: 'cr-0.2.0',
      horizon_days: 30,
      calibration_ref: 'portable',
      segment: 'all',
      period: 'all',
      basis: 'out_of_sample_prediction',
      status: 'shown',
      suppression_reasons: [],
      counts: {
        eligible: 99,
        scored: 97,
        evaluable: 91,
        flagged: 33,
        positive: 32,
        tp: 24,
        fp: 6,
        fn: 8,
        tn: 53,
      },
      excluded: [{ reason: 'dependency_bot', count: 1 }],
      not_scored: [{ reason: 'missing_merge_time_inputs', count: 2 }],
      not_evaluable: [
        { reason: 'horizon_not_mature', count: 5 },
        { reason: 'label_missing', count: 1 },
      ],
      // 24 of 30 flagged-and-evaluable PRs were repaired.
      precision: shownCell(30, 24 / 30, 0.6269, 0.9049),
      // 24 of 32 repaired PRs were flagged.
      recall: shownCell(32, 24 / 32, 0.5789, 0.8675),
      // 33 of 97 scored PRs were flagged, including the 3 immature ones.
      flag_rate: shownCell(97, 33 / 97, 0.2536, 0.439),
      // 32 of the 91 scored PRs with a known outcome were repaired.
      base_rate: shownCell(91, 32 / 91, 0.2614, 0.4539),
    });
  });

  it('reproduces the agent segment separately, with its own cell suppression', () => {
    expect(result(build, 'agent_attributed')).toEqual({
      target: 'cr-0.2.0',
      horizon_days: 30,
      calibration_ref: 'portable',
      segment: 'agent_attributed',
      period: 'all',
      basis: 'out_of_sample_prediction',
      status: 'shown',
      suppression_reasons: [],
      counts: {
        eligible: 50,
        scored: 49,
        evaluable: 46,
        flagged: 21,
        positive: 22,
        tp: 15,
        fp: 4,
        fn: 7,
        tn: 20,
      },
      excluded: [],
      not_scored: [{ reason: 'missing_merge_time_inputs', count: 1 }],
      not_evaluable: [
        { reason: 'horizon_not_mature', count: 2 },
        { reason: 'label_missing', count: 1 },
      ],
      // Only 19 flagged-and-evaluable agent PRs: below both v1 floors, so 15/19 is not shown.
      precision: hiddenCell(19, ['n_below_floor', 'reworked_below_floor']),
      recall: shownCell(22, 15 / 22, 0.4732, 0.8364),
      flag_rate: shownCell(49, 21 / 49, 0.3002, 0.5673),
      base_rate: shownCell(46, 22 / 46, 0.3412, 0.6186),
    });
  });

  it('produces exactly one result per available calibration and segment', () => {
    expect(
      build.retrospective.results.map((r) => [r.calibration_ref, r.segment]),
    ).toEqual([
      ['portable', 'all'],
      ['portable', 'agent_attributed'],
    ]);
    expect(build.eligibility).toEqual({ retrospective: true, reasons: [] });
  });

  it('is accepted by validateArbiterReportV2 with step 3’s head, calibrations and predictions', () => {
    const v1 = applyReportSuppression(reportDraftFixtures.prediction());
    const report = composeReportV2(v1, build);
    const validated = validateArbiterReportV2(report);
    expect(validated.ok ? [] : validated.errors).toEqual([]);
    expect(report.data_origin).toBe('fixture');
    expect(report.eligibility.retrospective).toBe(true);
    // The descriptive report is carried over untouched.
    expect(report.coverage).toEqual(v1.coverage);
    expect(report.aggregates).toEqual(v1.aggregates);
    // Nothing that identifies a change crosses into the report.
    const wire = JSON.stringify(
      report.prs.map((pr) => [pr.targets, pr.predictions]),
    );
    expect(wire).not.toMatch(/[0-9a-f]{40}|https?:|pull\//);
  });
});

describe('retrospective results: labels', () => {
  const PR: RetrospectiveCohortPr = {
    pr_number: 7,
    merge_sha: fixtureMergeSha(7),
    merged_at: MERGED_AT,
  };
  const labels = (
    over: Partial<RetrospectiveLabelInputs> = {},
  ): RetrospectiveLabelInputs => ({
    s2Labels: [s2Label(7, 'present')],
    repairPairs: [],
    envelope: ENVELOPE,
    ...over,
  });
  const target = (l: RetrospectiveLabelInputs, definition = 'cr-0.2.0') =>
    deriveRetrospectiveTarget(PR, definition, 30, l);

  it('projects only the definition version, horizon, status and outcome', () => {
    expect(target(labels({ repairPairs: [repairPair(7)] }))).toEqual({
      target: 'cr-0.2.0',
      horizon_days: 30,
      status: 'mature',
      positive: true,
    });
    expect(target(labels())).toEqual({
      target: 'cr-0.2.0',
      horizon_days: 30,
      status: 'mature',
      positive: false,
    });
  });

  it('uses the existing definitions: the head’s target decides which proxies count', () => {
    // An SZZ repair is corrective under cr-0.1.0 and not under cr-0.2.0.
    const szz = labels({ repairPairs: [repairPair(7, 'szz')] });
    expect(target(szz, 'cr-0.1.0').positive).toBe(true);
    expect(target(szz, 'cr-0.2.0').positive).toBe(false);
    // A fix after the horizon is not within it.
    const late = labels({ repairPairs: [repairPair(7, 'revert', 31)] });
    expect(target(late).positive).toBe(false);
    expect(
      target(labels({ repairPairs: [repairPair(7, 'revert', 30)] })).positive,
    ).toBe(true);
    expect(() => target(labels(), 'cr-9.9.9')).toThrow(/unknown/);
  });

  it('an immature or missing outcome has no positive value, so it is never a negative', () => {
    const none = (status: string) => ({
      target: 'cr-0.2.0',
      horizon_days: 30,
      status,
      positive: null,
    });
    // S2 says the horizon has not been reached.
    expect(
      target(labels({ s2Labels: [s2Label(7, 'missing_horizon')] })),
    ).toEqual(none('immature'));
    // S2 has a label, but repairs were only looked for up to day 29.
    expect(
      target(
        labels({ envelope: { ...ENVELOPE, as_of: '2026-08-30T00:00:00Z' } }),
      ),
    ).toEqual(none('immature'));
    // Exactly the horizon is mature.
    expect(
      target(
        labels({ envelope: { ...ENVELOPE, as_of: '2026-08-31T00:00:00Z' } }),
      ).status,
    ).toBe('mature');
    // No S2 row, or one that is missing for another reason.
    expect(target(labels({ s2Labels: [] }))).toEqual(none('missing'));
    expect(
      target(labels({ s2Labels: [s2Label(7, 'inaccessible_history')] })),
    ).toEqual(none('missing'));
  });

  it('joins on PR number and merge SHA, and treats an ambiguous link as missing', () => {
    // Labels for another PR, another landing or another horizon are not this PR's.
    const other = s2Label(8, 'present');
    const otherLanding = {
      ...s2Label(7, 'present'),
      merge_sha: 'e'.repeat(40),
    };
    const base = s2Label(7, 'present');
    const otherHorizon = {
      ...base,
      label: { ...base.label, horizon_days: 60 as const },
    };
    expect(
      target(labels({ s2Labels: [other, otherLanding, otherHorizon] })).status,
    ).toBe('missing');
    // A repair filed against another landing of the same PR.
    const relanded = repairPair(7);
    relanded.original = { ...relanded.original, merge_sha: 'e'.repeat(40) };
    expect(target(labels({ repairPairs: [relanded] })).status).toBe('missing');
    // Two label rows computed at the same instant.
    expect(
      target(
        labels({
          s2Labels: [s2Label(7, 'present'), s2Label(7, 'missing_horizon')],
        }),
      ).status,
    ).toBe('missing');
    // The later computation wins.
    expect(
      target(
        labels({
          s2Labels: [
            s2Label(7, 'missing_horizon', '2026-09-01T00:00:00Z'),
            s2Label(7, 'present', '2026-10-01T00:00:00Z'),
          ],
        }),
      ).status,
    ).toBe('mature');
  });

  it('keeps immature and missing outcomes out of every confusion count', () => {
    const base: Spec[] = [
      ...times(25, { flag: 'yes', agent: 'agent', outcome: 'pos' }),
      ...times(25, { flag: 'no', agent: 'agent', outcome: 'neg' }),
    ];
    const before = result(scenario(base).build, 'all');
    // Add flagged and unflagged PRs whose outcome is not known.
    const after = result(
      scenario([
        ...base,
        ...times(10, { flag: 'yes', agent: 'agent', outcome: 'immature' }),
        ...times(10, { flag: 'no', agent: 'agent', outcome: 'missing' }),
      ]).build,
      'all',
    );
    for (const k of ['tp', 'fp', 'fn', 'tn', 'positive', 'evaluable'] as const)
      expect(after.counts[k]).toBe(before.counts[k]);
    expect(after.precision).toEqual(before.precision);
    expect(after.recall).toEqual(before.recall);
    // They are scored PRs, so they do count toward the flag rate.
    expect(after.counts.scored).toBe(before.counts.scored + 20);
    expect(after.flag_rate.n).toBe(70);
    expect(after.not_evaluable).toEqual([
      { reason: 'horizon_not_mature', count: 10 },
      { reason: 'label_missing', count: 10 },
    ]);
  });
});

describe('retrospective results: suppression', () => {
  /** `positives` repaired PRs in the segment under test, with enough of everything else to clear the cell floor. */
  const withPositives = (positives: number, agent: Agent): Spec[] => [
    ...times(positives, { flag: 'yes', agent, outcome: 'pos' }),
    ...times(5, { flag: 'yes', agent, outcome: 'neg' }),
    ...times(25, { flag: 'no', agent, outcome: 'neg' }),
  ];

  it.each([
    [19, 'suppressed'],
    [20, 'shown'],
    [21, 'shown'],
  ] as const)('all PRs: %i positives is %s', (positives, status) => {
    const r = result(
      scenario(withPositives(positives, 'not_agent_signal')).build,
      'all',
    );
    expect(r.counts.positive).toBe(positives);
    expect(r.status).toBe(status);
    if (status === 'suppressed') {
      expect(r.suppression_reasons).toEqual([
        'n_below_floor',
        'reworked_below_floor',
      ]);
      // The positive floor hides every cell, including a flag rate with a large denominator.
      for (const c of cells(r)) {
        expect(c).toMatchObject({ value: null, ci: null, suppressed: true });
        expect(c.suppression_reasons).toContain('reworked_below_floor');
      }
      expect(r.flag_rate.n).toBe(49);
    } else {
      expect(r.suppression_reasons).toEqual([]);
      expect(cells(r).every((c) => !c.suppressed)).toBe(true);
      expect(r.recall).toEqual(
        shownCell(positives, 1, positives === 20 ? 0.8389 : 0.8454, 1),
      );
    }
  });

  it.each([
    [19, 'suppressed'],
    [20, 'shown'],
    [21, 'shown'],
  ] as const)(
    'agent segment: %i positives is %s, while all PRs stay shown',
    (positives, status) => {
      const { build } = scenario([
        ...withPositives(positives, 'agent'),
        ...withPositives(10, 'not_agent_signal'),
      ]);
      const agent = result(build, 'agent_attributed');
      expect(agent.counts.positive).toBe(positives);
      expect(agent.status).toBe(status);
      expect(cells(agent).every((c) => c.suppressed)).toBe(
        status === 'suppressed',
      );
      const all = result(build, 'all');
      expect(all.counts.positive).toBe(positives + 10);
      expect(all.status).toBe('shown');
      expect(cells(all).every((c) => !c.suppressed)).toBe(true);
      // One shown result is enough for the section.
      expect(build.eligibility).toEqual({ retrospective: true, reasons: [] });
    },
  );

  it('suppresses the all-PR result on its own floor even when most positives are agent PRs', () => {
    // 19 positives in total: the agent segment cannot be shown either, as it is a subset.
    const { build } = scenario([
      ...withPositives(15, 'agent'),
      ...times(4, { flag: 'yes', agent: 'unknown', outcome: 'pos' }),
    ]);
    expect(result(build, 'all').status).toBe('suppressed');
    expect(result(build, 'agent_attributed').status).toBe('suppressed');
    expect(build.eligibility).toEqual({
      retrospective: false,
      reasons: ['n_below_floor', 'reworked_below_floor'],
    });
  });

  it('applies v1’s denominator floors to each cell: 19 hides, 20 shows', () => {
    // 30 positives, so the result clears the positive floor. Precision's denominator is tp + fp.
    const precisionN = (flagged: number) =>
      result(
        scenario([
          ...times(flagged, { flag: 'yes', agent: 'agent', outcome: 'pos' }),
          ...times(30 - flagged, {
            flag: 'no',
            agent: 'agent',
            outcome: 'pos',
          }),
          ...times(30, { flag: 'no', agent: 'agent', outcome: 'neg' }),
        ]).build,
        'all',
      );
    const hidden = precisionN(19);
    expect(hidden.precision).toEqual(
      hiddenCell(19, ['n_below_floor', 'reworked_below_floor']),
    );
    // The other cells have their own denominators and stay shown.
    expect(hidden.status).toBe('shown');
    expect(hidden.recall.suppressed).toBe(false);
    expect(hidden.flag_rate.suppressed).toBe(false);
    expect(precisionN(20).precision).toEqual(shownCell(20, 1, 0.8389, 1));
  });

  it('uses the policy’s floors, not constants', () => {
    const specs = withPositives(5, 'agent');
    expect(result(scenario(specs).build, 'all').status).toBe('suppressed');
    const relaxed = {
      ...DEFAULT_REPORT_POLICY,
      min_cell_n: 5,
      min_reworked_for_retrospective: 5,
    };
    expect(result(scenario(specs, relaxed).build, 'all').status).toBe('shown');
    const strict = {
      ...DEFAULT_REPORT_POLICY,
      min_cell_n: 5,
      min_reworked_for_retrospective: 6,
    };
    expect(result(scenario(specs, strict).build, 'all').status).toBe(
      'suppressed',
    );
  });

  it('a sparse repo keeps its descriptive coverage, with every result suppressed', () => {
    const v1 = applyReportSuppression(reportDraftFixtures.sparse());
    expect(v1.prs).toHaveLength(12);
    const { build } = scenario([
      ...times(4, { flag: 'yes', agent: 'agent', outcome: 'pos' }),
      ...times(8, { flag: 'no', agent: 'agent', outcome: 'neg' }),
    ]);
    const report = composeReportV2(v1, build);
    const validated = validateArbiterReportV2(report);
    expect(validated.ok ? [] : validated.errors).toEqual([]);

    expect(report.retrospective.status).toBe('available');
    expect(report.retrospective.results).toHaveLength(2);
    for (const r of report.retrospective.results) {
      expect(r.status).toBe('suppressed');
      expect(r.suppression_reasons).toEqual([
        'n_below_floor',
        'reworked_below_floor',
      ]);
      // The counts are still there for audit; only the rates are withheld.
      expect(r.counts).toMatchObject({ scored: 12, positive: 4, tp: 4, tn: 8 });
      for (const c of cells(r))
        expect(c).toMatchObject({ value: null, ci: null, suppressed: true });
    }
    expect(report.eligibility.retrospective).toBe(false);
    expect(report.eligibility.reasons).toEqual(
      expect.arrayContaining(['reworked_below_floor']),
    );
    // Descriptive coverage is exactly v1's.
    expect(report.coverage).toEqual(v1.coverage);
    expect(report.aggregates).toEqual(v1.aggregates);
    expect(report.coverage.prs_enumerated).toBe(12);
  });
});

describe('retrospective results: no fabricated zero', () => {
  it('an empty cohort has zero counts and no shown value', () => {
    const { build } = scenario([]);
    expect(build.retrospective.status).toBe('available');
    expect(build.retrospective.results).toHaveLength(2);
    for (const r of build.retrospective.results) {
      expect(r.status).toBe('suppressed');
      expect(Object.values(r.counts).every((count) => count === 0)).toBe(true);
      for (const c of cells(r))
        expect(c).toEqual(
          hiddenCell(0, expect.arrayContaining(['n_below_floor']) as never),
        );
    }
    expect(build.prs).toEqual([]);
    expect(build.eligibility.retrospective).toBe(false);
  });

  it('a cohort where nothing could be scored has no shown value', () => {
    const { build } = scenario(
      times(40, { flag: 'not_scored', agent: 'agent', outcome: 'pos' }),
    );
    const r = result(build, 'all');
    expect(r.counts).toMatchObject({ eligible: 40, scored: 0, positive: 0 });
    for (const c of cells(r))
      expect(c).toMatchObject({
        n: 0,
        value: null,
        ci: null,
        suppressed: true,
      });
  });

  it('zero flags leaves precision undefined, not zero', () => {
    const { build } = scenario([
      ...times(25, { flag: 'no', agent: 'agent', outcome: 'pos' }),
      ...times(75, { flag: 'no', agent: 'agent', outcome: 'neg' }),
    ]);
    const r = result(build, 'all');
    expect(r.counts).toMatchObject({ flagged: 0, tp: 0, fp: 0, fn: 25 });
    // 0 of 0: there is no precision to report.
    expect(r.precision).toEqual(
      hiddenCell(0, ['n_below_floor', 'reworked_below_floor']),
    );
    // These zeros are measured, each over a real denominator: 0 of 25 repaired PRs and 0 of 100 scored PRs were flagged.
    expect(r.recall).toEqual(shownCell(25, 0, 0, 0.1332));
    expect(r.flag_rate).toEqual(shownCell(100, 0, 0, 0.037));
    const validated = validateArbiterReportV2(
      composeReportV2(
        applyReportSuppression(reportDraftFixtures.prediction()),
        build,
      ),
    );
    expect(validated.ok ? [] : validated.errors).toEqual([]);
  });

  it('a suppressed cell never carries a value or an interval', () => {
    for (const specs of [
      HAND_COUNTED,
      [],
      times(3, { flag: 'yes', agent: 'agent', outcome: 'pos' }),
    ])
      for (const r of scenario(specs).build.retrospective.results)
        for (const c of cells(r)) {
          expect(c.value === null).toBe(c.suppressed);
          expect(c.ci === null).toBe(c.suppressed);
          expect(c.suppression_reasons.length > 0).toBe(c.suppressed);
        }
  });
});

describe('retrospective results: missing provenance', () => {
  const base = scenario(HAND_COUNTED);
  const okScoring = base.input.scoring as RetrospectiveScoringOk;
  const v1 = applyReportSuppression(reportDraftFixtures.prediction());
  const expectUnavailable = (build: RetrospectiveBuild, reason: string) => {
    expect(build.retrospective).toEqual({
      status: 'unavailable',
      unavailable_reasons: [reason],
      heads: [],
      calibrations: [],
      results: [],
      scored_not_reported: null,
    });
    expect(build.eligibility).toEqual({
      retrospective: false,
      reasons: ['no_model_provenance'],
    });
    // No predictions and no targets: nothing a number could be rebuilt from.
    expect(build.prs).toHaveLength(100);
    for (const pr of build.prs) {
      expect(pr.predictions).toEqual([]);
      expect(pr.targets).toEqual([]);
    }
    const report = composeReportV2(v1, build);
    const validated = validateArbiterReportV2(report);
    expect(validated.ok ? [] : validated.errors).toEqual([]);
    expect(report.eligibility.retrospective).toBe(false);
    expect(report.eligibility.reasons).toContain('no_model_provenance');
    expect(report.coverage).toEqual(v1.coverage);
  };

  it('carries step 3’s typed reasons through when there is no valid artifact', () => {
    const scoring = scoreRetrospective({
      ...fixtureBundle(),
      artifact: null,
      prs: base.input.prs,
      evidence: [],
    });
    expectUnavailable(
      buildRetrospective({ ...base.input, scoring }),
      'no_artifact',
    );
  });

  it.each<[string, string, (s: RetrospectiveScoringOk) => void]>([
    [
      'an artifact with no digest',
      'provenance_invalid',
      (s) => (s.head.artifact_sha256 = ''),
    ],
    [
      'a head with no split manifest',
      'provenance_invalid',
      (s) => (s.head.training.split_manifest_sha256 = ''),
    ],
    [
      'a head with no label cutoff',
      'provenance_invalid',
      (s) => (s.head.training.labels_observed_by = ''),
    ],
    [
      'an available calibration with no threshold',
      'provenance_invalid',
      (s) => (s.calibrations[0]!.threshold = null),
    ],
    [
      'a calibration that belongs to another head',
      'provenance_invalid',
      (s) => (s.calibrations[0]!.head_ref = 'head-2'),
    ],
    [
      'no available calibration',
      'provenance_invalid',
      (s) => (s.calibrations = s.calibrations.slice(1)),
    ],
  ])('gives no results for %s', (_name, reason, tamper) => {
    const scoring = structuredClone(okScoring);
    tamper(scoring);
    expectUnavailable(buildRetrospective({ ...base.input, scoring }), reason);
  });

  it('gives no results when a fixture artifact meets real data, or the horizon is not the report’s', () => {
    expect(
      buildRetrospective({ ...base.input, dataOrigin: 'scan' }).retrospective
        .unavailable_reasons,
    ).toEqual(['artifact_unverified']);
    expect(
      buildRetrospective({ ...base.input, horizons: [14, 60] }).retrospective
        .unavailable_reasons,
    ).toEqual(['target_not_supported']);
  });

  it('refuses predictions that are not for this cohort', () => {
    const fewer = { ...base.input, prs: base.input.prs.slice(1) };
    expect(() => buildRetrospective(fewer)).toThrow(TypeError);
    const swapped = {
      ...base.input,
      prs: base.input.prs.map((pr, i) =>
        i === 0 ? { ...pr, merge_sha: 'e'.repeat(40) } : pr,
      ),
    };
    expect(() => buildRetrospective(swapped)).toThrow(TypeError);
    expect(() =>
      buildRetrospective({
        ...base.input,
        prs: [...base.input.prs, base.input.prs[0]!],
      }),
    ).toThrow(TypeError);
  });
});

describe('retrospective results: reproducibility', () => {
  it('gives byte-identical results for the same inputs', () => {
    const first = canonicalJson(scenario(HAND_COUNTED).build);
    expect(canonicalJson(scenario(HAND_COUNTED).build)).toBe(first);
    const { input } = scenario(HAND_COUNTED);
    expect(canonicalJson(buildRetrospective(input))).toBe(first);
    expect(canonicalJson(buildRetrospective(structuredClone(input)))).toBe(
      first,
    );
  });

  it('does not depend on the order evidence and labels arrive in', () => {
    const { input, build } = scenario(HAND_COUNTED);
    const shuffled = buildRetrospective({
      ...input,
      evidence: [...input.evidence].reverse(),
      labels: {
        ...input.labels,
        s2Labels: [...input.labels.s2Labels].reverse(),
        repairPairs: [...input.labels.repairPairs].reverse(),
      },
    });
    expect(canonicalJson(shuffled)).toBe(canonicalJson(build));
  });

  it('gives a byte-identical composed report', () => {
    const v1 = applyReportSuppression(reportDraftFixtures.prediction());
    const compose = () =>
      canonicalJson(composeReportV2(v1, scenario(HAND_COUNTED).build));
    expect(compose()).toBe(compose());
  });

  it('does not change its inputs', () => {
    const { input } = scenario(HAND_COUNTED);
    const before = canonicalJson(input);
    buildRetrospective(input);
    expect(canonicalJson(input)).toBe(before);
  });
});
