/**
 * Portable retrospective metrics and suppression (HOK-2826 step 4).
 *
 * Joins step 3's predictions to corrective-rework labels and produces the
 * `arbiter_report/v2` retrospective: per-PR targets and one result per
 * (target, horizon, calibration, segment), with the scanner's suppression
 * already applied.
 *
 * Nothing here defines an outcome or a count:
 * - labels come from the existing corrective-rework deriver and its S2
 *   linkage (`deriveCorrectiveRowsFromBases`), for the definition the head
 *   declares;
 * - every count comes from `deriveRetrospectiveCounts`, the same function the
 *   v2 validator recomputes with.
 *
 * No scanner emits this yet. Emission stays `arbiter_report/v1` until step 6.
 */
import {
  ARBITER_REPORT_V2_SCHEMA_VERSION,
  REPORT_SUPPRESSION_REASONS,
  RETROSPECTIVE_PERIODS,
  RETROSPECTIVE_SEGMENTS,
  deriveRetrospectiveCounts,
  projectSurvivalLabel,
  type ArbiterReportV1,
  type ArbiterReportV2,
  type ArbiterSurvivalLabelV1,
  type CorrectiveEnvelope,
  type HorizonDays,
  type PrPredictionV2,
  type PrRowV2,
  type PrTargetV2,
  type RepairPairV1,
  type ReportCell,
  type ReportPolicy,
  type RetrospectiveResultV2,
  type RetrospectiveCountRow,
  type RetrospectiveUnavailableReason,
  type SuppressionReason,
  type SurvivalLabelProjectionV1,
} from '@hokusai/core';
import { deriveCorrectiveRowsFromBases } from '../corpus/corrective.js';
import type { MergeEvidenceRow } from '../orchestrate/merge-evidence.js';
import { wilsonInterval } from '../report/stats.js';
import type { RetrospectiveScoring, RetrospectiveScoringOk } from './scorer.js';

const DAY_MS = 86_400_000;

/** One PR of the report cohort. `pr_number` and `merge_sha` are the join key step 3 uses. */
export interface RetrospectiveCohortPr {
  pr_number: number;
  merge_sha: string;
  merged_at: string;
}

/**
 * One PR's S2 survival label, as the scan keeps it: the privacy-safe
 * projection (outcome and canonical hash) plus the PR's identity.
 */
export interface RetrospectiveS2Base {
  pr_number: number;
  merge_sha: string;
  /** The PR's URL, as repair pairs name their original. */
  pr_url: string;
  /** When the label was computed. With several rows for one PR, the latest wins. */
  computed_at: string | null;
  label: SurvivalLabelProjectionV1;
}

/** The base for a full S2 row, or null when its PR URL carries no number. */
export function s2BaseFromLabel(
  label: ArbiterSurvivalLabelV1,
): RetrospectiveS2Base | null {
  const match = /\/pull\/(\d+)$/.exec(label.prUrl);
  return match
    ? {
        pr_number: Number(match[1]),
        merge_sha: label.envelope.merge_sha,
        pr_url: label.prUrl,
        computed_at: label.envelope.computed_at,
        label: projectSurvivalLabel(label),
      }
    : null;
}

/** What the existing labellers produced: S2 labels, accepted repair pairs, and the corrective envelope. */
export interface RetrospectiveLabelInputs {
  /** Only PRs that corrective detection covered. A PR with no entry has no outcome. */
  s2Labels: readonly RetrospectiveS2Base[];
  repairPairs: readonly RepairPairV1[];
  /** The definition is not chosen here: it is always the head's target. */
  envelope: Omit<CorrectiveEnvelope, 'schema_version' | 'definition_version'>;
}

export interface BuildRetrospectiveInput {
  /** Step 3's output, `ok` or `unavailable`. */
  scoring: RetrospectiveScoring;
  /** The report's cohort, in report order. */
  prs: readonly RetrospectiveCohortPr[];
  /** Merge-time evidence, read only for `agent_at_merge`. */
  evidence: readonly Pick<
    MergeEvidenceRow,
    'pr_number' | 'merge_sha' | 'agent_at_merge'
  >[];
  labels: RetrospectiveLabelInputs;
  policy: ReportPolicy;
  /** The report's `data_origin`. A fixture artifact never scores real data, or the reverse. */
  dataOrigin: 'scan' | 'fixture';
  /** The report's declared horizons (`scan.horizons_days`). */
  horizons: readonly HorizonDays[];
}

export type RetrospectivePrRow = Pick<
  PrRowV2,
  | 'pr_number'
  | 'merged_at'
  | 'agent_at_merge'
  | 'targets'
  | 'predictions'
  | 'author_is_bot'
  | 'dependency_bot'
> & { merge_sha: string };

export interface RetrospectiveBuild {
  retrospective: ArbiterReportV2['retrospective'];
  /** One per cohort PR, in cohort order. */
  prs: RetrospectivePrRow[];
  /** `retrospective` is true only when a result is shown; `reasons` says why not. */
  eligibility: { retrospective: boolean; reasons: SuppressionReason[] };
}

const keyOf = (pr: { pr_number: number; merge_sha: string }): string =>
  `${pr.pr_number}:${pr.merge_sha}`;
const ordered = (reasons: readonly SuppressionReason[]): SuppressionReason[] =>
  REPORT_SUPPRESSION_REASONS.filter((reason) => reasons.includes(reason));

// ---------------------------------------------------------------- labels

/**
 * One PR's outcome for the head's target and horizon.
 *
 * `positive` is set only when the outcome is mature. Anything that cannot be
 * established is `missing` or `immature`, and neither is ever a negative.
 * Only the definition version, horizon, status and boolean leave this
 * function: no URL, SHA, repair-pair id or reason code.
 */
export function deriveRetrospectiveTarget(
  pr: RetrospectiveCohortPr,
  target: string,
  horizonDays: HorizonDays,
  labels: RetrospectiveLabelInputs,
): PrTargetV2 {
  const state = (
    status: PrTargetV2['status'],
    positive: boolean | null = null,
  ): PrTargetV2 => ({ target, horizon_days: horizonDays, status, positive });

  // S2 linkage: the label row for this PR number, this landing and this horizon.
  const rows = labels.s2Labels.filter(
    (base) =>
      base.label.horizon_days === horizonDays &&
      base.merge_sha === pr.merge_sha &&
      base.pr_number === pr.pr_number,
  );
  if (!rows.length) return state('missing');
  // The latest computation wins, as in label queries. A tie is ambiguous.
  let s2 = rows[0]!;
  if (rows.length > 1) {
    const at = (base: RetrospectiveS2Base) =>
      Date.parse(base.computed_at ?? '');
    const newest = Math.max(...rows.map(at));
    const latest = rows.filter((base) => at(base) === newest);
    if (latest.length !== 1) return state('missing');
    s2 = latest[0]!;
  }

  const pairs = labels.repairPairs.filter(
    (pair) => pair.original.pr_url === s2.pr_url,
  );
  // A repair pair filed against another landing of this PR cannot be attributed to this one.
  if (pairs.some((pair) => pair.original.merge_sha !== pr.merge_sha))
    return state('missing');

  // The existing deriver, on the existing S2 link: the label's canonical hash and whether it is present.
  const [row] = deriveCorrectiveRowsFromBases(
    [
      {
        prUrl: s2.pr_url,
        horizon_days: horizonDays,
        base_label_hash: s2.label.label_hash,
        base_label_present: s2.label.outcome.report_outcome !== null,
      },
    ],
    pairs,
    { ...labels.envelope, definition_version: target },
  );
  if (!row || row.corrective === null)
    return state(
      s2.label.outcome.reason_codes.includes('missing_horizon')
        ? 'immature'
        : 'missing',
    );
  // "No fix yet" is only a negative once the whole horizon has been observed.
  const merged = Date.parse(pr.merged_at);
  const asOf = Date.parse(labels.envelope.as_of);
  if (!Number.isFinite(merged) || !Number.isFinite(asOf))
    return state('missing');
  if (merged + horizonDays * DAY_MS > asOf) return state('immature');
  return state('mature', row.corrective);
}

// ---------------------------------------------------------------- suppression

function cell(
  n: number,
  value: number | null,
  k: number,
  reasons: readonly SuppressionReason[],
): ReportCell {
  const interval = value === null ? null : wilsonInterval(k, n);
  if (reasons.length || value === null || interval === null)
    return {
      basis: 'out_of_sample_prediction',
      n,
      value: null,
      ci: null,
      suppressed: true,
      // A zero denominator has no value to show, whatever the floor is.
      suppression_reasons: ordered(
        reasons.length ? reasons : ['n_below_floor'],
      ),
    };
  return {
    basis: 'out_of_sample_prediction',
    n,
    value,
    ci: { ...interval, level: 0.95 },
    suppressed: false,
    suppression_reasons: [],
  };
}

/**
 * One result, with suppression applied to it alone. The rules are v1's:
 * - every cell needs a denominator of at least `min_cell_n`;
 * - precision and recall also need a denominator of at least
 *   `min_reworked_for_retrospective`;
 * - the result needs at least `min_reworked_for_retrospective` positives, or
 *   every cell is hidden.
 */
export function buildRetrospectiveResult(
  rows: readonly RetrospectiveCountRow[],
  key: Pick<
    RetrospectiveResultV2,
    'target' | 'horizon_days' | 'calibration_ref' | 'segment' | 'period'
  >,
  policy: ReportPolicy,
  readerCutoff: string | null,
): RetrospectiveResultV2 {
  const d = deriveRetrospectiveCounts(rows, key, readerCutoff);
  const floor = policy.min_reworked_for_retrospective;
  const whole: SuppressionReason[] =
    d.counts.positive < floor ? ['reworked_below_floor'] : [];
  const reasonsFor = (n: number, needsPositives: boolean) => [
    ...whole,
    ...(n < policy.min_cell_n ? (['n_below_floor'] as const) : []),
    ...(needsPositives && n < floor ? (['reworked_below_floor'] as const) : []),
  ];
  const precision = cell(
    d.precision.n,
    d.precision.value,
    d.counts.tp,
    reasonsFor(d.precision.n, true),
  );
  const recall = cell(
    d.recall.n,
    d.recall.value,
    d.counts.tp,
    reasonsFor(d.recall.n, true),
  );
  const flag_rate = cell(
    d.flag_rate.n,
    d.flag_rate.value,
    d.counts.flagged,
    reasonsFor(d.flag_rate.n, false),
  );
  const base_rate = cell(
    d.base_rate.n,
    d.base_rate.value,
    d.counts.positive,
    reasonsFor(d.base_rate.n, false),
  );
  const cells = [precision, recall, flag_rate, base_rate];
  const suppressed = cells.every((c) => c.suppressed);
  return {
    ...key,
    basis: 'out_of_sample_prediction',
    status: suppressed ? 'suppressed' : 'shown',
    suppression_reasons: suppressed
      ? ordered([...whole, ...cells.flatMap((c) => c.suppression_reasons)])
      : [],
    counts: d.counts,
    excluded: d.excluded,
    not_scored: d.not_scored,
    not_evaluable: d.not_evaluable,
    precision,
    recall,
    flag_rate,
    base_rate,
  };
}

// ---------------------------------------------------------------- build

const SHA256 = /^[0-9a-f]{64}$/;

/** Why step 3's output cannot back a result, or null when its provenance is complete. */
function provenanceGap(
  scoring: RetrospectiveScoringOk,
  input: BuildRetrospectiveInput,
): RetrospectiveUnavailableReason | null {
  const { head, calibrations } = scoring;
  if (scoring.data_origin !== input.dataOrigin) return 'artifact_unverified';
  if (!input.horizons.includes(head.horizon_days))
    return 'target_not_supported';
  const t = head.training;
  const available = calibrations.filter((c) => c.status === 'available');
  const complete =
    SHA256.test(head.artifact_sha256) &&
    (t.split_manifest_sha256 === null ||
      SHA256.test(t.split_manifest_sha256)) &&
    (t.dataset_version !== null || SHA256.test(t.dataset_sha256 ?? '')) &&
    Number.isFinite(Date.parse(t.rows_merged_before)) &&
    Number.isFinite(Date.parse(t.labels_observed_by)) &&
    Number.isFinite(Date.parse(head.trained_at)) &&
    available.length > 0 &&
    new Set(calibrations.map((c) => c.calibration_ref)).size ===
      calibrations.length &&
    calibrations.every((c) => c.head_ref === head.head_ref) &&
    available.every((c) => c.threshold !== null && c.version !== null);
  return complete ? null : 'provenance_invalid';
}

/**
 * Build the retrospective for a report cohort. Pure: the same inputs give the
 * same value.
 *
 * When step 3 is `unavailable`, or its output is missing provenance, the
 * retrospective is `unavailable` with typed reasons: no results, no
 * predictions and no targets.
 */
export function buildRetrospective(
  input: BuildRetrospectiveInput,
): RetrospectiveBuild {
  const { scoring, policy } = input;
  const agentAt = new Map<string, PrRowV2['agent_at_merge'] | undefined>();
  // Two evidence rows for one PR are ambiguous, so its attribution stays unknown.
  for (const row of input.evidence)
    agentAt.set(
      keyOf(row),
      agentAt.has(keyOf(row)) ? undefined : row.agent_at_merge,
    );
  const seen = new Set<string>();
  for (const pr of input.prs) {
    if (seen.has(keyOf(pr)))
      throw new TypeError('Retrospective results: duplicate PR');
    seen.add(keyOf(pr));
  }
  const bare = (pr: RetrospectiveCohortPr): RetrospectivePrRow => ({
    pr_number: pr.pr_number,
    merge_sha: pr.merge_sha,
    merged_at: pr.merged_at,
    agent_at_merge: agentAt.get(keyOf(pr)) ?? 'unknown',
    targets: [],
    predictions: [],
  });
  const unavailable = (
    reasons: RetrospectiveUnavailableReason[],
  ): RetrospectiveBuild => ({
    retrospective: {
      status: 'unavailable',
      unavailable_reasons: reasons,
      heads: [],
      calibrations: [],
      results: [],
      scored_not_reported: null,
    },
    prs: input.prs.map(bare),
    eligibility: { retrospective: false, reasons: ['no_model_provenance'] },
  });

  if (scoring.status !== 'ok') return unavailable([...scoring.reasons]);
  const gap = provenanceGap(scoring, input);
  if (gap) return unavailable([gap]);

  const { head } = scoring;
  const predictions = new Map<string, PrPredictionV2[]>();
  for (const scored of scoring.prs) {
    if (predictions.has(keyOf(scored)))
      throw new TypeError('Retrospective results: PR scored twice');
    predictions.set(keyOf(scored), scored.predictions);
  }
  // The join is exact in both directions: every cohort PR was scored, and nothing else was.
  if (
    predictions.size !== input.prs.length ||
    input.prs.some((pr) => !predictions.has(keyOf(pr)))
  )
    throw new TypeError(
      'Retrospective results: predictions do not match the cohort',
    );

  const prs = input.prs.map(
    (pr): RetrospectivePrRow => ({
      ...bare(pr),
      targets: [
        deriveRetrospectiveTarget(
          pr,
          head.target,
          head.horizon_days,
          input.labels,
        ),
      ],
      predictions: predictions.get(keyOf(pr))!.map((p) => ({ ...p })),
    }),
  );
  // A head with a reader gets every result twice: all PRs, and PRs merged after the reader's cutoff.
  const readerCutoff = head.reader?.knowledge_cutoff ?? null;
  const periods = RETROSPECTIVE_PERIODS.filter(
    (period) => period === 'all' || readerCutoff !== null,
  );
  const results = scoring.calibrations
    .filter((c) => c.status === 'available')
    .flatMap((c) =>
      periods.flatMap((period) =>
        RETROSPECTIVE_SEGMENTS.map((segment) =>
          buildRetrospectiveResult(
            prs,
            {
              target: head.target,
              horizon_days: head.horizon_days,
              calibration_ref: c.calibration_ref,
              segment,
              period,
            },
            policy,
            readerCutoff,
          ),
        ),
      ),
    );
  const shown = results.some((r) => r.status === 'shown');
  return {
    retrospective: {
      status: 'available',
      unavailable_reasons: [],
      heads: [structuredClone(head)],
      calibrations: structuredClone(scoring.calibrations),
      results,
      scored_not_reported: structuredClone(scoring.scored_not_reported ?? null),
    },
    prs,
    eligibility: {
      retrospective: shown,
      reasons: shown
        ? []
        : ordered(results.flatMap((r) => r.suppression_reasons)),
    },
  };
}

const RETROSPECTIVE_REASONS: readonly SuppressionReason[] = [
  'reworked_below_floor',
  'no_model_provenance',
];

/**
 * Combine a suppressed `arbiter_report/v1` with a retrospective build into an
 * `arbiter_report/v2` value. The descriptive report is carried over unchanged.
 * Not an emitter: step 6 decides when a scanner writes v2.
 */
export function composeReportV2(
  v1: ArbiterReportV1,
  build: RetrospectiveBuild,
): ArbiterReportV2 {
  const {
    retrospective: _retrospective,
    model_provenance: _provenance,
    ...core
  } = structuredClone(v1);
  void _retrospective;
  void _provenance;
  const byNumber = new Map<number, RetrospectivePrRow | undefined>();
  for (const row of build.prs)
    byNumber.set(row.pr_number, byNumber.has(row.pr_number) ? undefined : row);
  if (build.prs.length !== v1.prs.length)
    throw new TypeError(
      'Retrospective results: cohort is not the report’s PRs',
    );
  return {
    ...core,
    schema_version: ARBITER_REPORT_V2_SCHEMA_VERSION,
    policy: { ...core.policy, min_local_calibration_labels: null },
    prs: core.prs.map((pr) => {
      const { prediction: _prediction, ...row } = pr;
      void _prediction;
      const built = byNumber.get(pr.pr_number);
      if (!built)
        throw new TypeError(
          'Retrospective results: cohort is not the report’s PRs',
        );
      return {
        ...row,
        agent_at_merge: built.agent_at_merge,
        ...(built.author_is_bot === undefined
          ? {}
          : { author_is_bot: built.author_is_bot }),
        ...(built.dependency_bot === undefined
          ? {}
          : { dependency_bot: built.dependency_bot }),
        targets: built.targets,
        predictions: built.predictions,
      };
    }),
    eligibility: {
      ...core.eligibility,
      retrospective: build.eligibility.retrospective,
      reasons: ordered([
        ...core.eligibility.reasons.filter(
          (reason) => !RETROSPECTIVE_REASONS.includes(reason),
        ),
        ...build.eligibility.reasons,
      ]),
    },
    retrospective: build.retrospective,
  };
}
