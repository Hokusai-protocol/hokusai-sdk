/**
 * Local scorer adapter for the merge-time retrospective (HOK-2826 step 3).
 *
 * Loads one head artifact, proves it may make an out-of-sample claim about
 * this repo, and scores PRs from merge-time evidence. Any failed load check
 * means no predictive claim: the result is `unavailable` with typed reasons
 * and no scores.
 *
 * The module is pure. The caller supplies the artifact and split-manifest
 * bytes, so nothing here reads a file, a clock or the network, and the same
 * inputs always give the same scores and flags. The threshold is read from
 * the artifact at load and frozen: scoring takes no threshold, so it cannot be
 * chosen from the PRs being evaluated.
 *
 * The output is an internal value, not an `arbiter_report/v2` payload. Step 4
 * turns it into results.
 *
 * The artifact envelope below is a placeholder until HOK-2825 fixes the
 * released head's format. Only synthetic `data_origin: fixture` artifacts can
 * be scored today, because the only runtime is the fixture one.
 */
import { createHash } from 'node:crypto';
import {
  RETROSPECTIVE_TARGETS,
  REWORK_RISK_FEATURE_MANIFEST,
  REWORK_RISK_FEATURE_MANIFEST_VERSION,
  isFlaggedAtThreshold,
  mergedAtOrBeforeCutoff,
  type PrPredictionV2,
  type RetrospectiveCalibrationV2,
  type ScoredNotReportedV2,
  type RetrospectiveHeadV2,
  type RetrospectiveUnavailableReason,
} from '@hokusai/core';
import { hashRepoId, isRepoDatabaseId } from '../repo-identity.js';
import type { MergeEvidenceRow } from '../orchestrate/merge-evidence.js';

export const HEAD_ARTIFACT_SCHEMA = 'hokusai-head-artifact/fixture-1' as const;
export const SPLIT_MANIFEST_SCHEMA =
  'hokusai-split-manifest/fixture-1' as const;

const [CONTRACT_ID, CONTRACT_VERSION] =
  REWORK_RISK_FEATURE_MANIFEST_VERSION.split('/') as [string, string];
/** The only input contract the merge-time evidence layer produces. */
export const SCORER_FEATURE_CONTRACT = Object.freeze({
  id: CONTRACT_ID,
  version: CONTRACT_VERSION,
});
/**
 * The only preprocessing this adapter performs: integers and numbers pass
 * through, booleans become 0 or 1, and a null takes the input's declared
 * `impute` value or, when that is null, leaves the PR unscored.
 */
export const SCORER_PREPROCESSING = Object.freeze({
  id: 'numeric-impute',
  version: '1.0.0',
});
const SUPPORTED_KINDS = ['integer', 'number', 'boolean'] as const;
type InputKind = (typeof SUPPORTED_KINDS)[number];

export const PORTABLE_CALIBRATION_REF = 'portable';
export const REPO_CALIBRATION_REF = 'repo';
const HEAD_REF = 'head-1';
const DEPENDENCY_BOT_COLUMN = 'segment.author.dependency_bot';

/** Each load check that can fail, with the report-level reason it maps to. */
export const SCORER_LOAD_CHECKS = {
  artifact_missing: 'no_artifact',
  digest_mismatch: 'artifact_unverified',
  artifact_malformed: 'artifact_unverified',
  runtime_unsupported: 'artifact_unverified',
  feature_contract_mismatch: 'artifact_unverified',
  preprocessing_mismatch: 'artifact_unverified',
  score_direction_mismatch: 'artifact_unverified',
  model_invalid: 'artifact_unverified',
  target_mismatch: 'target_not_supported',
  horizon_mismatch: 'target_not_supported',
  training_provenance_invalid: 'provenance_invalid',
  threshold_provenance_invalid: 'provenance_invalid',
  split_manifest_missing: 'provenance_invalid',
  split_manifest_digest_mismatch: 'provenance_invalid',
  split_manifest_malformed: 'provenance_invalid',
  split_manifest_inconsistent: 'provenance_invalid',
  repo_identity_missing: 'provenance_invalid',
  split_unsupported: 'provenance_invalid',
  // Precomputed scores (HOK-3552, `precomputed.ts`).
  scores_incomplete: 'artifact_unverified',
  scores_flag_mismatch: 'artifact_unverified',
  scores_repo_mismatch: 'provenance_invalid',
  scores_after_merge: 'provenance_invalid',
  repo_in_training_or_holdout: 'provenance_invalid',
  membership_unverifiable: 'provenance_invalid',
} as const satisfies Record<string, RetrospectiveUnavailableReason>;
export type ScorerLoadCheck = keyof typeof SCORER_LOAD_CHECKS;

/** Executes one artifact format. A real format arrives with HOK-2825. */
export interface ScorerRuntime {
  readonly artifact_format: string;
  /** Artifact origins this runtime may score. */
  readonly data_origins: readonly ('fixture' | 'scan')[];
  /** Returns a pure scoring function over the ordered inputs, or null when the model is invalid. */
  compile(
    model: unknown,
    width: number,
  ): ((vector: readonly number[]) => number) | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactly = (
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> =>
  isObject(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

/** Synthetic logistic model for fixtures: `{ intercept, weights }`. */
export const FIXTURE_LINEAR_RUNTIME: ScorerRuntime = Object.freeze({
  artifact_format: 'fixture-linear',
  data_origins: ['fixture'] as const,
  compile(model: unknown, width: number) {
    if (!hasExactly(model, ['intercept', 'weights'])) return null;
    const { intercept, weights } = model;
    if (typeof intercept !== 'number' || !Number.isFinite(intercept))
      return null;
    if (!Array.isArray(weights) || weights.length !== width) return null;
    const w: number[] = [];
    for (const weight of weights as unknown[]) {
      if (typeof weight !== 'number' || !Number.isFinite(weight)) return null;
      w.push(weight);
    }
    return (vector: readonly number[]) => {
      let z = intercept;
      for (let i = 0; i < w.length; i++) z += w[i]! * vector[i]!;
      return 1 / (1 + Math.exp(-z));
    };
  },
});

export interface RetrospectiveScorerInput {
  /** The head artifact's bytes, or null when none was supplied. */
  artifact: Uint8Array | null;
  /** The split manifest the artifact names by hash, or null when none was supplied. */
  splitManifest: Uint8Array | null;
  /** What the scan was pinned to. The artifact must match all of it. */
  expected: {
    artifact_sha256: string;
    target: string;
    horizon_days: number;
  };
  /**
   * GitHub's stable repository ID (`databaseId`). Membership is keyed on it,
   * not on owner/name, so a renamed or transferred training repo is still
   * recognised. Null when the ID is unknown, which means no claim.
   */
  repo: { database_id: number | null };
  /** Defaults to the fixture runtime, the only one that exists before HOK-2825. */
  runtimes?: readonly ScorerRuntime[];
}

export interface ScorablePr {
  pr_number: number;
  merge_sha: string;
  merged_at: string;
}

export interface PrScoring {
  pr_number: number;
  merge_sha: string;
  /** Exactly one per available calibration. */
  predictions: PrPredictionV2[];
}

export interface RetrospectiveScoringOk {
  status: 'ok';
  /** The artifact's origin. A fixture artifact never supports a claim about real data. */
  data_origin: 'fixture' | 'scan';
  head: RetrospectiveHeadV2;
  calibrations: RetrospectiveCalibrationV2[];
  prs: PrScoring[];
  /** What became of every PR in a file of scores. Absent when the scores are computed here. */
  scored_not_reported?: ScoredNotReportedV2 | null;
}

/** The report's window, so a file of scores can say which of its PRs fall outside it. */
export interface ScoringWindow {
  merged_from: string;
  merged_to: string;
}
export interface RetrospectiveScoringUnavailable {
  status: 'unavailable';
  reasons: RetrospectiveUnavailableReason[];
  /** The specific checks that failed; `reasons` is their report-level summary. */
  failed_checks: ScorerLoadCheck[];
}
export type RetrospectiveScoring =
  | RetrospectiveScoringOk
  | RetrospectiveScoringUnavailable;

/** A verified head with its threshold fixed. Scoring cannot change either. */
export interface LoadedRetrospectiveScorer {
  readonly status: 'ok';
  readonly data_origin: 'fixture' | 'scan';
  readonly head: RetrospectiveHeadV2;
  readonly calibrations: readonly RetrospectiveCalibrationV2[];
  score(
    prs: readonly ScorablePr[],
    evidence: readonly MergeEvidenceRow[],
    window?: ScoringWindow,
  ): RetrospectiveScoringOk;
}

// ---------------------------------------------------------------- parsing

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const SPLITS = ['leave_repo_out', 'time_split'] as const;
type Split = (typeof SPLITS)[number];
const MAX_INPUTS = 64;

const matches = (pattern: RegExp, value: unknown): value is string =>
  typeof value === 'string' && pattern.test(value);
const isTimestamp = (value: unknown): value is string =>
  matches(TIMESTAMP, value) && Number.isFinite(Date.parse(value));
const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
const later = (a: string, b: string): string =>
  Date.parse(a) >= Date.parse(b) ? a : b;

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

interface ArtifactInput {
  name: string;
  kind: string;
  impute: number | null;
}
interface ArtifactEnvelope {
  data_origin: 'fixture' | 'scan';
  head_id: string;
  head_version: string;
  artifact_format: string;
  feature_contract: { id: string; version: string };
  inputs: ArtifactInput[];
  preprocessing: { id: string; version: string };
  target: string;
  horizon_days: number;
  score_direction: string;
  dependency_bots: 'excluded' | 'included';
  training: unknown;
  calibration: unknown;
  trained_at: unknown;
  model: unknown;
}

const versioned = (value: unknown): { id: string; version: string } | null =>
  hasExactly(value, ['id', 'version']) &&
  typeof value.id === 'string' &&
  typeof value.version === 'string'
    ? { id: value.id, version: value.version }
    : null;

/** Shape only. Whether the declared values are acceptable is decided by the load checks. */
function parseEnvelope(value: unknown): ArtifactEnvelope | null {
  if (
    !hasExactly(value, [
      'artifact_schema',
      'data_origin',
      'head_id',
      'head_version',
      'artifact_format',
      'feature_contract',
      'inputs',
      'preprocessing',
      'target',
      'horizon_days',
      'score_direction',
      'cohort',
      'training',
      'calibration',
      'trained_at',
      'model',
    ])
  )
    return null;
  const featureContract = versioned(value.feature_contract);
  const preprocessing = versioned(value.preprocessing);
  const cohort = value.cohort;
  if (
    value.artifact_schema !== HEAD_ARTIFACT_SCHEMA ||
    (value.data_origin !== 'fixture' && value.data_origin !== 'scan') ||
    !matches(ID, value.head_id) ||
    !matches(SEMVER, value.head_version) ||
    !matches(ID, value.artifact_format) ||
    !featureContract ||
    !preprocessing ||
    typeof value.target !== 'string' ||
    typeof value.horizon_days !== 'number' ||
    typeof value.score_direction !== 'string' ||
    !hasExactly(cohort, ['dependency_bots']) ||
    (cohort.dependency_bots !== 'excluded' &&
      cohort.dependency_bots !== 'included') ||
    !Array.isArray(value.inputs) ||
    value.inputs.length === 0 ||
    value.inputs.length > MAX_INPUTS
  )
    return null;
  const inputs: ArtifactInput[] = [];
  for (const input of value.inputs as unknown[]) {
    if (
      !hasExactly(input, ['name', 'kind', 'impute']) ||
      typeof input.name !== 'string' ||
      typeof input.kind !== 'string' ||
      !(
        input.impute === null ||
        (typeof input.impute === 'number' && Number.isFinite(input.impute))
      )
    )
      return null;
    inputs.push({ name: input.name, kind: input.kind, impute: input.impute });
  }
  return {
    data_origin: value.data_origin,
    head_id: value.head_id,
    head_version: value.head_version,
    artifact_format: value.artifact_format,
    feature_contract: featureContract,
    inputs,
    preprocessing,
    target: value.target,
    horizon_days: value.horizon_days,
    score_direction: value.score_direction,
    dependency_bots: cohort.dependency_bots,
    training: value.training,
    calibration: value.calibration,
    trained_at: value.trained_at,
    model: value.model,
  };
}

interface TrainingProvenance {
  corpus_id: string;
  dataset_version: string;
  repo_count: number;
  supported_splits: Split[];
  split_manifest_sha256: string;
  rows_merged_before: string;
  labels_observed_by: string;
  trained_at: string;
}

const DAY_MS = 86_400_000;
/**
 * Labels were mature when read, and read before the artifact was finalised:
 * the newest row had its full horizon to be reworked before
 * `labels_observed_by`. A row observed sooner carries a censored label.
 */
const cutoffsMature = (
  rows: string,
  labels: string,
  trainedAt: string,
  horizonDays: number,
) =>
  Date.parse(rows) + horizonDays * DAY_MS <= Date.parse(labels) &&
  Date.parse(labels) <= Date.parse(trainedAt);

function parseTraining(
  value: unknown,
  trainedAt: unknown,
  horizonDays: number,
): TrainingProvenance | null {
  if (
    !hasExactly(value, [
      'corpus_id',
      'dataset_version',
      'repo_count',
      'supported_splits',
      'split_manifest_sha256',
      'rows_merged_before',
      'labels_observed_by',
    ]) ||
    !matches(ID, value.corpus_id) ||
    !matches(SEMVER, value.dataset_version) ||
    typeof value.repo_count !== 'number' ||
    !Number.isInteger(value.repo_count) ||
    value.repo_count < 1 ||
    !Array.isArray(value.supported_splits) ||
    !(value.supported_splits as unknown[]).every((split) =>
      (SPLITS as readonly unknown[]).includes(split),
    ) ||
    !matches(SHA256, value.split_manifest_sha256) ||
    !isTimestamp(value.rows_merged_before) ||
    !isTimestamp(value.labels_observed_by) ||
    !isTimestamp(trainedAt) ||
    !cutoffsMature(
      value.rows_merged_before,
      value.labels_observed_by,
      trainedAt,
      horizonDays,
    )
  )
    return null;
  return {
    corpus_id: value.corpus_id,
    dataset_version: value.dataset_version,
    repo_count: value.repo_count,
    supported_splits: value.supported_splits as Split[],
    split_manifest_sha256: value.split_manifest_sha256,
    rows_merged_before: value.rows_merged_before,
    labels_observed_by: value.labels_observed_by,
    trained_at: trainedAt,
  };
}

interface PortableCalibration {
  version: string;
  threshold: number;
  rows_merged_before: string;
  labels_observed_by: string;
}

/**
 * The portable threshold and the provenance of its fit. The fit must name the
 * same split manifest as training, so the membership check below covers the
 * repos the threshold was chosen on.
 */
function parseCalibration(
  value: unknown,
  training: TrainingProvenance,
  horizonDays: number,
): PortableCalibration | null {
  if (
    !hasExactly(value, ['kind', 'version', 'threshold', 'fit']) ||
    value.kind !== 'portable' ||
    !matches(SEMVER, value.version)
  )
    return null;
  const { threshold, fit } = value;
  if (
    !hasExactly(threshold, ['value', 'comparison']) ||
    threshold.comparison !== 'gte' ||
    typeof threshold.value !== 'number' ||
    !(threshold.value >= 0 && threshold.value <= 1)
  )
    return null;
  if (
    !hasExactly(fit, [
      'split_manifest_sha256',
      'rows_merged_before',
      'labels_observed_by',
    ]) ||
    fit.split_manifest_sha256 !== training.split_manifest_sha256 ||
    !isTimestamp(fit.rows_merged_before) ||
    !isTimestamp(fit.labels_observed_by) ||
    !cutoffsMature(
      fit.rows_merged_before,
      fit.labels_observed_by,
      training.trained_at,
      horizonDays,
    )
  )
    return null;
  return {
    version: value.version,
    threshold: threshold.value,
    rows_merged_before: fit.rows_merged_before,
    labels_observed_by: fit.labels_observed_by,
  };
}

const SPLIT_SETS = ['training', 'tuning', 'calibration'] as const;

/** Returns every repo hash the head saw in training, tuning or calibration, or a failed check. */
function readSplitManifest(
  bytes: Uint8Array,
  training: TrainingProvenance,
):
  | { salt: string; members: Set<string> }
  | 'split_manifest_malformed'
  | 'split_manifest_inconsistent' {
  const value = parseJson(bytes);
  if (
    !hasExactly(value, [
      'split_manifest_schema',
      'corpus_id',
      'dataset_version',
      'repo_hash_salt',
      'repos',
      'rows_merged_before',
      'labels_observed_by',
    ]) ||
    value.split_manifest_schema !== SPLIT_MANIFEST_SCHEMA ||
    typeof value.repo_hash_salt !== 'string' ||
    value.repo_hash_salt.length === 0 ||
    !hasExactly(value.repos, SPLIT_SETS) ||
    !isTimestamp(value.rows_merged_before) ||
    !isTimestamp(value.labels_observed_by)
  )
    return 'split_manifest_malformed';
  const members = new Set<string>();
  for (const set of SPLIT_SETS) {
    const hashes = value.repos[set];
    if (!Array.isArray(hashes)) return 'split_manifest_malformed';
    for (const hash of hashes as unknown[]) {
      if (!matches(SHA256, hash)) return 'split_manifest_malformed';
      members.add(hash);
    }
  }
  // The manifest must describe the same dataset the artifact says it was trained on.
  if (
    value.corpus_id !== training.corpus_id ||
    value.dataset_version !== training.dataset_version ||
    members.size !== training.repo_count ||
    Date.parse(value.rows_merged_before) !==
      Date.parse(training.rows_merged_before) ||
    Date.parse(value.labels_observed_by) !==
      Date.parse(training.labels_observed_by)
  )
    return 'split_manifest_inconsistent';
  return { salt: value.repo_hash_salt, members };
}

const MANIFEST_ENTRIES = new Map(
  REWORK_RISK_FEATURE_MANIFEST.entries.map((entry) => [entry.name, entry]),
);

/** Every input is a distinct, non-segment column of the supported contract, with its declared kind. */
function inputsMatchContract(env: ArtifactEnvelope): boolean {
  if (
    env.feature_contract.id !== SCORER_FEATURE_CONTRACT.id ||
    env.feature_contract.version !== SCORER_FEATURE_CONTRACT.version
  )
    return false;
  const names = new Set(env.inputs.map((input) => input.name));
  return (
    names.size === env.inputs.length &&
    env.inputs.every((input) => {
      const entry = MANIFEST_ENTRIES.get(input.name);
      return entry !== undefined && !entry.segment && entry.kind === input.kind;
    })
  );
}

const unavailable = (
  checks: readonly ScorerLoadCheck[],
): RetrospectiveScoringUnavailable => {
  const failed = [...new Set(checks)];
  return {
    status: 'unavailable',
    reasons: [...new Set(failed.map((check) => SCORER_LOAD_CHECKS[check]))],
    failed_checks: failed,
  };
};

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

// ---------------------------------------------------------------- load

/**
 * Verify an artifact for this repo. Returns a scorer with its threshold
 * fixed, or `unavailable` with every check that failed.
 */
export function loadRetrospectiveScorer(
  input: RetrospectiveScorerInput,
): LoadedRetrospectiveScorer | RetrospectiveScoringUnavailable {
  if (input.artifact === null) return unavailable(['artifact_missing']);
  // Nothing inside the artifact is trusted until its bytes match the pinned digest.
  if (
    !matches(SHA256, input.expected.artifact_sha256) ||
    sha256(input.artifact) !== input.expected.artifact_sha256
  )
    return unavailable(['digest_mismatch']);
  const env = parseEnvelope(parseJson(input.artifact));
  if (!env) return unavailable(['artifact_malformed']);

  const failed: ScorerLoadCheck[] = [];
  const runtime = (input.runtimes ?? [FIXTURE_LINEAR_RUNTIME]).find(
    (candidate) => candidate.artifact_format === env.artifact_format,
  );
  if (!runtime || !runtime.data_origins.includes(env.data_origin))
    failed.push('runtime_unsupported');
  if (!inputsMatchContract(env)) failed.push('feature_contract_mismatch');
  if (
    env.preprocessing.id !== SCORER_PREPROCESSING.id ||
    env.preprocessing.version !== SCORER_PREPROCESSING.version ||
    env.inputs.some(
      (item) => !(SUPPORTED_KINDS as readonly string[]).includes(item.kind),
    )
  )
    failed.push('preprocessing_mismatch');
  if (env.score_direction !== 'higher_is_riskier')
    failed.push('score_direction_mismatch');
  const scoreVector = runtime?.compile(env.model, env.inputs.length) ?? null;
  if (runtime && !scoreVector) failed.push('model_invalid');

  // The head is only ever scored against the target and horizon it declares.
  if (
    env.target !== input.expected.target ||
    !RETROSPECTIVE_TARGETS.includes(env.target)
  )
    failed.push('target_mismatch');
  if (
    env.horizon_days !== input.expected.horizon_days ||
    ![14, 30, 60].includes(env.horizon_days)
  )
    failed.push('horizon_mismatch');

  // Maturity is judged against the horizon the artifact itself declares.
  const training = parseTraining(
    env.training,
    env.trained_at,
    env.horizon_days,
  );
  if (!training) failed.push('training_provenance_invalid');
  const calibration = training
    ? parseCalibration(env.calibration, training, env.horizon_days)
    : null;
  if (training && !calibration) failed.push('threshold_provenance_invalid');

  let split: Split | null = null;
  const repoId: unknown = input.repo?.database_id;
  if (!isRepoDatabaseId(repoId)) failed.push('repo_identity_missing');
  if (input.splitManifest === null) failed.push('split_manifest_missing');
  else if (training) {
    if (sha256(input.splitManifest) !== training.split_manifest_sha256)
      failed.push('split_manifest_digest_mismatch');
    else {
      const manifest = readSplitManifest(input.splitManifest, training);
      if (typeof manifest === 'string') failed.push(manifest);
      else if (isRepoDatabaseId(repoId)) {
        // Membership in any set (training, tuning or calibration) rules out leave-repo-out.
        const member = manifest.members.has(hashRepoId(manifest.salt, repoId));
        split = member ? 'time_split' : 'leave_repo_out';
        if (!training.supported_splits.includes(split))
          failed.push('split_unsupported');
      }
    }
  }

  if (
    failed.length ||
    !runtime ||
    !scoreVector ||
    !training ||
    !calibration ||
    !split
  )
    return unavailable(failed);

  const head: RetrospectiveHeadV2 = deepFreeze({
    head_ref: HEAD_REF,
    head_id: env.head_id,
    head_version: env.head_version,
    artifact_sha256: input.expected.artifact_sha256,
    artifact_format: env.artifact_format,
    feature_contract: { ...env.feature_contract },
    target: env.target,
    horizon_days: env.horizon_days as 14 | 30 | 60,
    score_direction: 'higher_is_riskier' as const,
    reader: null,
    training: {
      corpus_id: training.corpus_id,
      dataset_version: training.dataset_version,
      dataset_sha256: null,
      repo_count: training.repo_count,
      repo_membership:
        split === 'time_split' ? ('included' as const) : ('excluded' as const),
      split,
      split_manifest_sha256: training.split_manifest_sha256,
      // The cutoffs cover everything the head saw: its training rows and the rows its threshold was fitted on.
      rows_merged_before: later(
        training.rows_merged_before,
        calibration.rows_merged_before,
      ),
      labels_observed_by: later(
        training.labels_observed_by,
        calibration.labels_observed_by,
      ),
    },
    trained_at: training.trained_at,
  });
  const threshold = Object.freeze({
    value: calibration.threshold,
    comparison: 'gte' as const,
  });
  const calibrations: readonly RetrospectiveCalibrationV2[] = deepFreeze([
    {
      calibration_ref: PORTABLE_CALIBRATION_REF,
      head_ref: HEAD_REF,
      kind: 'portable' as const,
      version: calibration.version,
      status: 'available' as const,
      unavailable_reasons: [],
      threshold,
      fit: null,
    },
    // N is undefined until HOK-2824, so the repo-calibrated variant is never produced here.
    {
      calibration_ref: REPO_CALIBRATION_REF,
      head_ref: HEAD_REF,
      kind: 'repo_calibrated' as const,
      version: null,
      status: 'unavailable' as const,
      unavailable_reasons: ['local_calibration_undefined' as const],
      threshold: null,
      fit: null,
    },
  ]);
  const inputs = env.inputs as (ArtifactInput & { kind: InputKind })[];
  const excludeBots = env.dependency_bots === 'excluded';

  const none = (
    status: 'not_scored' | 'excluded',
    reason: NonNullable<PrPredictionV2['reason']>,
  ): PrPredictionV2 => ({
    calibration_ref: PORTABLE_CALIBRATION_REF,
    status,
    reason,
    score: null,
    flagged: null,
  });

  function predict(
    pr: ScorablePr,
    row: MergeEvidenceRow | undefined,
  ): PrPredictionV2 {
    // A merge time that cannot be read cannot be shown to follow the cutoff.
    if (!isTimestamp(pr.merged_at))
      return none('not_scored', 'unsupported_input');
    if (
      split === 'time_split' &&
      mergedAtOrBeforeCutoff(pr.merged_at, head.training.labels_observed_by)
    )
      return none('excluded', 'merged_before_split');
    if (!row) return none('not_scored', 'missing_merge_time_inputs');
    if (excludeBots) {
      const bot = row.values[DEPENDENCY_BOT_COLUMN] ?? null;
      if (bot === true) return none('excluded', 'dependency_bot');
      // Cohort membership that cannot be established is not assumed.
      if (bot === null) return none('not_scored', 'missing_merge_time_inputs');
      if (bot !== false) return none('not_scored', 'unsupported_input');
    }
    const vector: number[] = [];
    let missing = false;
    for (const item of inputs) {
      const value = row.values[item.name] ?? null;
      if (value === null) {
        if (item.impute === null) missing = true;
        vector.push(item.impute ?? 0);
      } else if (item.kind === 'boolean') {
        if (typeof value !== 'boolean')
          return none('not_scored', 'unsupported_input');
        vector.push(value ? 1 : 0);
      } else {
        if (
          typeof value !== 'number' ||
          !Number.isFinite(value) ||
          (item.kind === 'integer' && !Number.isInteger(value))
        )
          return none('not_scored', 'unsupported_input');
        vector.push(value);
      }
    }
    if (missing) return none('not_scored', 'missing_merge_time_inputs');
    // Rounded so the reported score, not a hidden extra digit, decides the flag.
    const score = Math.round(scoreVector!(vector) * 1e12) / 1e12;
    if (!(score >= 0 && score <= 1))
      return none('not_scored', 'unsupported_input');
    return {
      calibration_ref: PORTABLE_CALIBRATION_REF,
      status: 'scored',
      reason: null,
      score,
      flagged: isFlaggedAtThreshold(score, threshold),
    };
  }

  const key = (pr: { pr_number: number; merge_sha: string }) =>
    `${pr.pr_number}:${pr.merge_sha}`;

  return Object.freeze({
    status: 'ok' as const,
    data_origin: env.data_origin,
    head,
    calibrations,
    score(
      prs: readonly ScorablePr[],
      evidence: readonly MergeEvidenceRow[],
    ): RetrospectiveScoringOk {
      const rows = new Map<string, MergeEvidenceRow | undefined>();
      // Two evidence rows for one PR are ambiguous, so neither is used.
      for (const row of evidence)
        rows.set(key(row), rows.has(key(row)) ? undefined : row);
      const seen = new Set<string>();
      return {
        status: 'ok',
        data_origin: env.data_origin,
        head,
        calibrations: [...calibrations],
        prs: prs.map((pr) => {
          if (seen.has(key(pr)))
            throw new TypeError('Retrospective scoring: duplicate PR');
          seen.add(key(pr));
          return {
            pr_number: pr.pr_number,
            merge_sha: pr.merge_sha,
            predictions: [predict(pr, rows.get(key(pr)))],
          };
        }),
      };
    },
  });
}

/** Load, then score. `unavailable` carries no scores. */
export function scoreRetrospective(
  input: RetrospectiveScorerInput & {
    prs: readonly ScorablePr[];
    evidence: readonly MergeEvidenceRow[];
  },
): RetrospectiveScoring {
  const scorer = loadRetrospectiveScorer(input);
  return scorer.status === 'ok'
    ? scorer.score(input.prs, input.evidence)
    : scorer;
}
