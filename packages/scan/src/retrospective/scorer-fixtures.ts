/**
 * Synthetic head artifacts and evidence rows for scorer tests (HOK-2826).
 * Everything here is made up and declares `data_origin: fixture`: the model,
 * its weights, its threshold, its cutoffs and the repos in its split manifest.
 * Not exported from the package.
 */
import { createHash } from 'node:crypto';
import { REWORK_RISK_FEATURE_MANIFEST } from '@hokusai/core';
import { hashRepo } from '../example-reports/select.js';
import type { MergeEvidenceRow } from '../orchestrate/merge-evidence.js';
import {
  FIXTURE_LINEAR_RUNTIME,
  HEAD_ARTIFACT_SCHEMA,
  SCORER_FEATURE_CONTRACT,
  SCORER_PREPROCESSING,
  SPLIT_MANIFEST_SCHEMA,
  type RetrospectiveScorerInput,
} from './scorer.js';

export const FIXTURE_REPO = { owner: 'example', name: 'repo' };
export const FIXTURE_THRESHOLD = 0.5;
const SALT = 'fixture-salt';
const encode = (value: unknown): Uint8Array =>
  new TextEncoder().encode(JSON.stringify(value));
export const sha256Hex = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- fixtures are mutated freely to build invalid cases
type Loose = any;

export interface FixtureBundleOptions {
  /** The repo being scored. Default: `FIXTURE_REPO`. */
  repo?: { owner: string; name: string };
  /** Put that repo in one of the head's sets. Default: in none. */
  memberOf?: 'training' | 'tuning' | 'calibration';
  /** Mutate the split manifest before it is hashed into the artifact. */
  split?: (manifest: Loose) => void;
  /** Mutate the artifact before it is pinned. */
  artifact?: (artifact: Loose) => void;
}

/** A consistent artifact, split manifest and pin. Tests break one part at a time. */
export function fixtureBundle(
  options: FixtureBundleOptions = {},
): RetrospectiveScorerInput & {
  artifact: Uint8Array;
  splitManifest: Uint8Array;
} {
  const repo = options.repo ?? FIXTURE_REPO;
  const other = (n: number) => hashRepo(SALT, `fixture-org/repo-${n}`);
  const repos = {
    training: [other(1), other(2), other(3)],
    tuning: [other(4)],
    calibration: [other(5)],
  };
  if (options.memberOf)
    repos[options.memberOf].push(hashRepo(SALT, `${repo.owner}/${repo.name}`));
  const manifest: Loose = {
    split_manifest_schema: SPLIT_MANIFEST_SCHEMA,
    corpus_id: 'fixture-corpus',
    dataset_version: '1.0.0',
    repo_hash_salt: SALT,
    repos,
    rows_merged_before: '2026-01-01T00:00:00Z',
    labels_observed_by: '2026-02-01T00:00:00Z',
  };
  options.split?.(manifest);
  const splitManifest = encode(manifest);
  const splitHash = sha256Hex(splitManifest);
  const artifact: Loose = {
    artifact_schema: HEAD_ARTIFACT_SCHEMA,
    data_origin: 'fixture',
    head_id: 'fixture-head',
    head_version: '1.0.0',
    artifact_format: FIXTURE_LINEAR_RUNTIME.artifact_format,
    feature_contract: { ...SCORER_FEATURE_CONTRACT },
    inputs: [
      { name: 'feature.shape.loc_touched', kind: 'integer', impute: null },
      { name: 'feature.process.review_count', kind: 'integer', impute: null },
      { name: 'feature.shape.tests_changed', kind: 'boolean', impute: null },
      {
        name: 'feature.history.newest_file_age_days',
        kind: 'number',
        impute: 0,
      },
    ],
    preprocessing: { ...SCORER_PREPROCESSING },
    target: 'cr-0.2.0',
    horizon_days: 30,
    score_direction: 'higher_is_riskier',
    cohort: { dependency_bots: 'excluded' },
    training: {
      corpus_id: 'fixture-corpus',
      dataset_version: '1.0.0',
      repo_count: Object.values(repos).flat().length,
      supported_splits: ['leave_repo_out', 'time_split'],
      split_manifest_sha256: splitHash,
      rows_merged_before: '2026-01-01T00:00:00Z',
      labels_observed_by: '2026-02-01T00:00:00Z',
    },
    calibration: {
      kind: 'portable',
      version: '1.0.0',
      threshold: { value: FIXTURE_THRESHOLD, comparison: 'gte' },
      fit: {
        split_manifest_sha256: splitHash,
        rows_merged_before: '2026-01-15T00:00:00Z',
        labels_observed_by: '2026-02-15T00:00:00Z',
      },
    },
    trained_at: '2026-03-01T00:00:00Z',
    model: { intercept: -1, weights: [0.004, -0.5, -0.8, -0.001] },
  };
  options.artifact?.(artifact);
  const bytes = encode(artifact);
  return {
    artifact: bytes,
    splitManifest,
    expected: {
      artifact_sha256: sha256Hex(bytes),
      target: 'cr-0.2.0',
      horizon_days: 30,
    },
    repo: { owner: repo.owner, name: repo.name },
  };
}

export const fixtureMergeSha = (prNumber: number): string =>
  prNumber.toString(16).padStart(40, '0');

/** An evidence row with every manifest column null except the ones given. */
export function fixtureEvidenceRow(
  prNumber: number,
  values: MergeEvidenceRow['values'],
): MergeEvidenceRow {
  return {
    pr_number: prNumber,
    merge_sha: fixtureMergeSha(prNumber),
    agent_at_merge: 'unknown',
    text_descriptor: {
      task_type: null,
      complexity: null,
      description_length_bucket: null,
    },
    values: {
      ...Object.fromEntries(
        REWORK_RISK_FEATURE_MANIFEST.entries.map((entry) => [entry.name, null]),
      ),
      'segment.author.dependency_bot': false,
      ...values,
    },
  };
}

/** Deterministic, varied inputs for PR `i`: scores fall on both sides of the fixture threshold. */
export const fixtureInputs = (i: number): MergeEvidenceRow['values'] => ({
  'feature.shape.loc_touched': ((i * 53) % 900) + 10,
  'feature.process.review_count': i % 4,
  'feature.shape.tests_changed': i % 2 === 0,
  'feature.history.newest_file_age_days': i * 1.5,
});
