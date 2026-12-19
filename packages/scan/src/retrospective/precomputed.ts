/**
 * Precomputed scores for the merge-time retrospective (HOK-3552, HOK-3722).
 *
 * Both Rework Risk models read each PR's title, description and diff through a
 * language model, so neither can run inside the scanner. `rework-risk/0.2.0`
 * asks a frontier reader and combines its answers with merge-time features
 * (`rework_risk_scores/1.1.0`). The fine-tuned model the live Check serves
 * reads the PR itself and has no separate reader (`rework_risk_scores/1.2.0`).
 * The data pipeline's scoring command (HOK-3549) writes a `rework_risk_scores` file, and
 * this module turns that file into the same value the fixture scorer returns:
 * a head, its calibrations and one prediction per PR. Step 4
 * (`buildRetrospective`) cannot tell the two apart.
 *
 * Every check the fixture scorer makes has a counterpart here. Any failure
 * means no predictive claim: the result is `unavailable` with typed reasons
 * and no scores.
 *
 * - The file's bytes must hash to the pinned digest before anything is read.
 * - The file must be complete, for this repo, target and horizon, built on
 *   the scanner's own feature contract, and carry full training provenance.
 * - A repo listed in a corpus manifest is in the training data or the
 *   held-out slice. It is never reported as unseen. The reason is the same
 *   for both, so the output says nothing about which repos are held out.
 * - A flag is recomputed from the score and the stored threshold.
 * - A score built for a time after its PR merged stops the scan.
 *
 * The module is pure: it reads no file, clock or network. The scores file
 * holds numbers and hashes only; no title, body or diff reaches this module.
 */
import { createHash } from 'node:crypto';
import {
  RETROSPECTIVE_TARGETS,
  REWORK_RISK_FEATURE_MANIFEST_VERSION,
  SCORED_NOT_REPORTED_REASONS,
  isFlaggedAtThreshold,
  mergedAfterReaderCutoff,
  type PrPredictionV2,
  type RetrospectiveCalibrationV2,
  type RetrospectivePeriod,
  type ScoredNotReportedReason,
  type ScoredNotReportedV2,
  type RetrospectiveHeadV2,
} from '@hokusai/core';
import { repoKey } from '../repo-identity.js';
import {
  PORTABLE_CALIBRATION_REF,
  REPO_CALIBRATION_REF,
  SCORER_LOAD_CHECKS,
  type LoadedRetrospectiveScorer,
  type RetrospectiveScoringOk,
  type RetrospectiveScoringUnavailable,
  type ScorablePr,
  type ScorerLoadCheck,
  type ScoringWindow,
} from './scorer.js';

/** The 0.2.0 scores schema. 1.0.0 lacks the model file hash and the per-row `as_of`. */
export const PRECOMPUTED_SCORES_SCHEMA = 'rework_risk_scores/1.1.0' as const;
/** The fine-tuned model's scores schema: no reader, a text input contract, and a training-overlap check. */
export const FINE_TUNED_SCORES_SCHEMA = 'rework_risk_scores/1.2.0' as const;
/** How the head names its artifact: the fitted model file the scores came from. */
export const PRECOMPUTED_ARTIFACT_FORMAT = 'rework-risk-model-joblib';
/** The fine-tuned model's artifact: the manifest the live API loads (samplers, threshold, training repos as hashes). */
export const FINE_TUNED_ARTIFACT_FORMAT = 'rework-risk-tinker-manifest';
/** What the fine-tuned model reads: the merge-time state of HOK-3026, rendered into its prompt. */
export const FINE_TUNED_INPUT_CONTRACT = 'jev-state/0.1.0';
const CORPUS_ID = 'rework-risk-development';
const FINE_TUNED_CORPUS_ID = 'rework-risk-agent-corpus';
const HEAD_REF = 'head-1';
const DAY_MS = 86_400_000;

/** Whether a repo is in the training data or the held-out slice. `TrainingExclusion` qualifies. */
export interface MembershipCheck {
  /** How many repos the check knows. Zero means it can prove nothing. */
  readonly size: number;
  has(repo: string): boolean;
}

export interface PrecomputedScoresInput {
  /** The scores file's bytes, or null when none was supplied. */
  scores: Uint8Array | null;
  /** What the scan was pinned to. The file must match all of it. */
  expected: { scores_sha256: string; target: string; horizon_days: number };
  /** The repo being scanned, as `owner/name`. */
  repo: string;
  /** Corpus membership. Null, or empty, fails closed. */
  membership: MembershipCheck | null;
}

/** A PR's score was built for a time after the PR merged: the scan stops. */
export class ScoreAfterMergeError extends Error {
  readonly failedChecks: readonly ScorerLoadCheck[] = ['scores_after_merge'];
  constructor(readonly prNumber: number) {
    super(`The score for PR #${prNumber} was built for a time after it merged`);
    this.name = 'ScoreAfterMergeError';
  }
}

const SHA1 = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MODEL_ID = /^[a-z0-9][a-z0-9._:/@-]{0,119}$/;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const probability = (value: unknown): value is number =>
  typeof value === 'number' && value >= 0 && value <= 1;
/** A readable instant as the report writes timestamps, or null. */
const timestamp = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time)
    ? new Date(time).toISOString().replace('.000Z', 'Z')
    : null;
};

interface ScoreRow {
  merge_sha: string;
  as_of: number;
  probability: number;
  model_answer_obtained: boolean;
}

function parseRows(
  value: unknown,
  threshold: number | null,
  failed: Set<ScorerLoadCheck>,
): Map<number, ScoreRow> {
  const rows = new Map<number, ScoreRow>();
  if (!Array.isArray(value)) {
    failed.add('artifact_malformed');
    return rows;
  }
  for (const row of value as unknown[]) {
    const asOf = isObject(row) ? Date.parse(String(row.as_of)) : NaN;
    if (
      !isObject(row) ||
      !Number.isInteger(row.pr_number) ||
      (row.pr_number as number) < 1 ||
      rows.has(row.pr_number as number) ||
      typeof row.merge_sha !== 'string' ||
      !SHA1.test(row.merge_sha) ||
      !Number.isFinite(asOf) ||
      !probability(row.probability) ||
      typeof row.flagged !== 'boolean' ||
      typeof row.model_answer_obtained !== 'boolean'
    ) {
      failed.add('artifact_malformed');
      continue;
    }
    // The file's own flag must follow the stored threshold: nothing was flagged by another rule.
    if (
      threshold !== null &&
      row.flagged !==
        isFlaggedAtThreshold(row.probability, { value: threshold })
    )
      failed.add('scores_flag_mismatch');
    rows.set(row.pr_number as number, {
      merge_sha: row.merge_sha,
      as_of: asOf,
      probability: row.probability,
      model_answer_obtained: row.model_answer_obtained,
    });
  }
  return rows;
}

/**
 * Verify a scores file and return a scorer over its rows, or `unavailable`
 * with every failed check.
 */
export function loadPrecomputedScores(
  input: PrecomputedScoresInput,
): LoadedRetrospectiveScorer | RetrospectiveScoringUnavailable {
  const failed = new Set<ScorerLoadCheck>();
  const unavailable = (): RetrospectiveScoringUnavailable => {
    const checks = (
      Object.keys(SCORER_LOAD_CHECKS) as ScorerLoadCheck[]
    ).filter((check) => failed.has(check));
    return {
      status: 'unavailable',
      reasons: [...new Set(checks.map((check) => SCORER_LOAD_CHECKS[check]))],
      failed_checks: checks,
    };
  };
  if (!input.scores) {
    failed.add('artifact_missing');
    return unavailable();
  }
  // Nothing in the file is read before its bytes match the pin.
  if (
    createHash('sha256').update(input.scores).digest('hex') !==
    input.expected.scores_sha256
  ) {
    failed.add('digest_mismatch');
    return unavailable();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(input.scores),
    );
  } catch {
    parsed = null;
  }
  const header =
    isObject(parsed) && isObject(parsed.header) ? parsed.header : null;
  const model = header && isObject(header.model) ? header.model : null;
  const target = model && isObject(model.target) ? model.target : null;
  const reader = model && isObject(model.reader) ? model.reader : null;
  const thresholdFit =
    model && isObject(model.threshold) ? model.threshold : null;
  const fineTuned =
    isObject(header) && header.schema_version === FINE_TUNED_SCORES_SCHEMA;
  if (
    !isObject(parsed) ||
    !header ||
    !model ||
    !target ||
    // 0.2.0 must name its reader. The fine-tuned model must say it has none.
    (fineTuned
      ? model.reader !== null || model.kind !== 'fine_tuned'
      : !reader) ||
    !thresholdFit
  ) {
    failed.add('artifact_malformed');
    return unavailable();
  }
  if (
    header.schema_version !== PRECOMPUTED_SCORES_SCHEMA &&
    header.schema_version !== FINE_TUNED_SCORES_SCHEMA
  )
    failed.add('runtime_unsupported');
  if (header.complete !== true || header.unresolved_readings !== 0)
    failed.add('scores_incomplete');
  if (
    typeof header.repo !== 'string' ||
    repoKey(header.repo) !== repoKey(input.repo)
  )
    failed.add('scores_repo_mismatch');
  const contract = fineTuned
    ? FINE_TUNED_INPUT_CONTRACT
    : REWORK_RISK_FEATURE_MANIFEST_VERSION;
  if (
    (fineTuned ? model.input_contract : model.feature_manifest_version) !==
    contract
  )
    failed.add('feature_contract_mismatch');

  const [headId, headVersion, ...extra] = String(model.model_version).split(
    '/',
  );
  const threshold = probability(thresholdFit.probability)
    ? thresholdFit.probability
    : null;
  if (
    !headId ||
    !headVersion ||
    extra.length ||
    !SEMVER.test(headVersion) ||
    !SHA256.test(String(header.model_file_sha256)) ||
    // A fitted 0.2.0 file pins its recipe. The fine-tuned manifest pins its samplers itself.
    (!fineTuned && !SHA256.test(String(model.recipe_sha256)))
  )
    failed.add('artifact_malformed');
  if (threshold === null) failed.add('threshold_provenance_invalid');

  const horizon = target.horizon_days;
  if (
    target.definition_version !== input.expected.target ||
    !RETROSPECTIVE_TARGETS.includes(String(target.definition_version))
  )
    failed.add('target_mismatch');
  if (
    horizon !== input.expected.horizon_days ||
    ![14, 30, 60].includes(horizon)
  )
    failed.add('horizon_mismatch');

  // Training provenance: the cutoffs, in order, with labels a full horizon old when they were read.
  const rowsMergedBefore = timestamp(model.training_rows_merged_before);
  const labelsObservedBy = timestamp(target.label_as_of);
  const trainedAt = timestamp(model.training_dataset_created_at);
  const repoCount = header.training_repository_count;
  if (
    !rowsMergedBefore ||
    !labelsObservedBy ||
    !trainedAt ||
    !SHA256.test(String(model.training_rows_sha256)) ||
    !Number.isInteger(repoCount) ||
    (repoCount as number) < 1 ||
    typeof horizon !== 'number' ||
    Date.parse(rowsMergedBefore) + horizon * DAY_MS >
      Date.parse(labelsObservedBy) ||
    Date.parse(labelsObservedBy) > Date.parse(trainedAt) ||
    (reader &&
      (typeof reader.model !== 'string' ||
        !MODEL_ID.test(reader.model) ||
        typeof reader.knowledge_cutoff !== 'string' ||
        !DATE.test(reader.knowledge_cutoff)))
  )
    failed.add('training_provenance_invalid');

  // Membership. The scoring command refuses its own training repos; the corpus
  // manifests also cover the held-out slice, which the model file does not list.
  if (header.split !== 'leave-repo-out') failed.add('split_unsupported');
  if (!input.membership || input.membership.size === 0)
    failed.add('membership_unverifiable');
  else if (input.membership.has(input.repo))
    failed.add('repo_in_training_or_holdout');
  // The fine-tuned model trained on far more repos than any corpus manifest here lists. Its
  // scorer checks the repo against the manifest's own training list and says so.
  if (fineTuned) {
    const overlap = isObject(header.training_overlap)
      ? header.training_overlap
      : null;
    if (!overlap || overlap.checked !== true || overlap.in_training !== false)
      failed.add('repo_in_training_or_holdout');
  }

  const rows = parseRows(parsed.rows, threshold, failed);
  if (failed.size) return unavailable();

  const head: RetrospectiveHeadV2 = Object.freeze({
    head_ref: HEAD_REF,
    head_id: headId!,
    head_version: headVersion!,
    artifact_sha256: header.model_file_sha256 as string,
    artifact_format: fineTuned
      ? FINE_TUNED_ARTIFACT_FORMAT
      : PRECOMPUTED_ARTIFACT_FORMAT,
    feature_contract: Object.freeze({
      id: contract.split('/')[0]!,
      version: contract.split('/')[1]!,
    }),
    target: target.definition_version as string,
    horizon_days: horizon as 14 | 30 | 60,
    score_direction: 'higher_is_riskier' as const,
    reader: reader
      ? Object.freeze({
          model: reader.model as string,
          knowledge_cutoff: reader.knowledge_cutoff as string,
        })
      : null,
    training: Object.freeze({
      corpus_id: fineTuned ? FINE_TUNED_CORPUS_ID : CORPUS_ID,
      dataset_version: null,
      dataset_sha256: model.training_rows_sha256 as string,
      repo_count: repoCount as number,
      repo_membership: 'excluded' as const,
      split: 'leave_repo_out' as const,
      // The training-repo list is inside the model file, which `artifact_sha256` covers.
      split_manifest_sha256: null,
      rows_merged_before: rowsMergedBefore!,
      labels_observed_by: labelsObservedBy!,
    }),
    // Fits are deterministic given the dataset, so the dataset's assembly time dates the head.
    trained_at: trainedAt!,
  });
  const fixed = Object.freeze({
    value: threshold!,
    comparison: 'gte' as const,
  });
  const calibrations: readonly RetrospectiveCalibrationV2[] = Object.freeze([
    Object.freeze({
      calibration_ref: PORTABLE_CALIBRATION_REF,
      head_ref: HEAD_REF,
      kind: 'portable' as const,
      version: headVersion!,
      status: 'available' as const,
      unavailable_reasons: [],
      threshold: fixed,
      fit: null,
    }),
    // Repo calibration waits on HOK-2824; it is typed as unavailable, never invented.
    Object.freeze({
      calibration_ref: REPO_CALIBRATION_REF,
      head_ref: HEAD_REF,
      kind: 'repo_calibrated' as const,
      version: null,
      status: 'unavailable' as const,
      unavailable_reasons: ['local_calibration_undefined' as const],
      threshold: null,
      fit: null,
    }),
  ]);

  const predict = (pr: ScorablePr): PrPredictionV2 => {
    const none = (
      reason: 'missing_merge_time_inputs' | 'unsupported_input',
    ): PrPredictionV2 => ({
      calibration_ref: PORTABLE_CALIBRATION_REF,
      status: 'not_scored',
      reason,
      score: null,
      flagged: null,
    });
    const row = rows.get(pr.pr_number);
    // A score for another landing commit is not this PR's score.
    if (!row || row.merge_sha !== pr.merge_sha)
      return none('missing_merge_time_inputs');
    const mergedAt = Date.parse(pr.merged_at);
    if (!Number.isFinite(mergedAt)) return none('unsupported_input');
    if (row.as_of > mergedAt) throw new ScoreAfterMergeError(pr.pr_number);
    // Without the reader's answer the model fell back to features alone: that is not this head's score.
    if (!row.model_answer_obtained) return none('missing_merge_time_inputs');
    return {
      calibration_ref: PORTABLE_CALIBRATION_REF,
      status: 'scored',
      reason: null,
      score: row.probability,
      flagged: isFlaggedAtThreshold(row.probability, fixed),
    };
  };

  /**
   * Every row of the file is either a row of the report or counted under a
   * reason. The report has one row per landing commit, so PRs that landed
   * together are not all in it (HOK-3596).
   */
  const account = (
    prs: readonly ScorablePr[],
    window: ScoringWindow | undefined,
  ): ScoredNotReportedV2 => {
    const reportedKeys = new Set(
      prs.map((pr) => `${pr.pr_number}:${pr.merge_sha}`),
    );
    const landed = new Set(prs.map((pr) => pr.merge_sha));
    const from = window ? Date.parse(window.merged_from) : NaN;
    const to = window ? Date.parse(window.merged_to) : NaN;
    const periods: RetrospectivePeriod[] = head.reader
      ? ['all', 'after_reader_cutoff']
      : ['all'];
    return {
      head_ref: HEAD_REF,
      calibration_ref: PORTABLE_CALIBRATION_REF,
      periods: periods.map((period) => {
        let scored = 0;
        let reported = 0;
        const missing: ScoredNotReportedReason[] = [];
        const flagged: ScoredNotReportedReason[] = [];
        for (const [prNumber, row] of rows) {
          // The file's `as_of` is the merge time the score was built for.
          if (
            period === 'after_reader_cutoff' &&
            !mergedAfterReaderCutoff(
              new Date(row.as_of).toISOString(),
              head.reader!.knowledge_cutoff,
            )
          )
            continue;
          scored++;
          if (reportedKeys.has(`${prNumber}:${row.merge_sha}`)) {
            reported++;
            continue;
          }
          const reason: ScoredNotReportedReason = landed.has(row.merge_sha)
            ? 'shared_landing_commit'
            : (Number.isFinite(from) && row.as_of < from) ||
                (Number.isFinite(to) && row.as_of > to)
              ? 'outside_report_window'
              : 'not_in_report';
          missing.push(reason);
          if (
            row.model_answer_obtained &&
            isFlaggedAtThreshold(row.probability, fixed)
          )
            flagged.push(reason);
        }
        const tally = (seen: readonly ScoredNotReportedReason[]) =>
          SCORED_NOT_REPORTED_REASONS.flatMap((reason) => {
            const count = seen.filter((item) => item === reason).length;
            return count ? [{ reason, count }] : [];
          });
        return {
          period,
          scored,
          reported,
          not_reported: tally(missing),
          not_reported_flagged: tally(flagged),
        };
      }),
    };
  };

  return Object.freeze({
    status: 'ok' as const,
    data_origin: 'scan' as const,
    head,
    calibrations,
    score(
      prs: readonly ScorablePr[],
      _evidence?: unknown,
      window?: ScoringWindow,
    ): RetrospectiveScoringOk {
      const seen = new Set<string>();
      return {
        scored_not_reported: account(prs, window),
        status: 'ok',
        data_origin: 'scan',
        head,
        calibrations: [...calibrations],
        prs: prs.map((pr) => {
          const key = `${pr.pr_number}:${pr.merge_sha}`;
          if (seen.has(key))
            throw new TypeError('Retrospective scoring: duplicate PR');
          seen.add(key);
          return {
            pr_number: pr.pr_number,
            merge_sha: pr.merge_sha,
            predictions: [predict(pr)],
          };
        }),
      };
    },
  });
}
