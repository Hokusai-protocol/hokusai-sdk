/**
 * Synthetic `rework_risk_scores` files for tests (HOK-3552). The shape is the
 * data pipeline's (HOK-3549); every value is made up.
 */
import { createHash } from 'node:crypto';
import { REWORK_RISK_FEATURE_MANIFEST_VERSION } from '@hokusai/core';
import {
  FINE_TUNED_INPUT_CONTRACT,
  FINE_TUNED_SCORES_SCHEMA,
  PRECOMPUTED_SCORES_SCHEMA,
} from './precomputed.js';

export interface ScoresFixtureRow {
  pr_number: number;
  merge_sha: string;
  /** The merge time the features were built for. */
  as_of: string;
  probability: number;
  flagged?: boolean;
  model_answer_obtained?: boolean;
}

export const SCORES_FIXTURE_THRESHOLD = 0.5;
export const SCORES_FIXTURE_MODEL_SHA256 = 'c'.repeat(64);

/** A complete, valid scores value. `edit` changes it before it is serialized. */
export function scoresFixture(
  repo: string,
  rows: readonly ScoresFixtureRow[],
  edit?: (value: {
    header: Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- tests break the header freely
    rows: Record<string, unknown>[];
  }) => void,
) {
  const ranked = [...rows].sort(
    (a, b) => b.probability - a.probability || a.pr_number - b.pr_number,
  );
  const value = {
    header: {
      schema_version: PRECOMPUTED_SCORES_SCHEMA,
      repo,
      split: 'leave-repo-out',
      window: {
        from: '2025-04-01T00:00:00+00:00',
        until: '2026-04-01T00:00:00+00:00',
      },
      complete: true,
      unresolved_readings: 0,
      model_file_sha256: SCORES_FIXTURE_MODEL_SHA256,
      training_repository_count: 12,
      model: {
        model_version: 'rework-risk/0.2.0',
        recipe_sha256: 'd'.repeat(64),
        training_rows: 1000,
        training_rows_sha256: 'e'.repeat(64),
        training_rows_merged_before: '2025-01-15T00:00:00Z',
        training_dataset_created_at: '2025-03-02T00:00:00Z',
        target: {
          name: 'corrective_rework',
          horizon_days: 30,
          definition_version: 'cr-0.2.0',
          label_as_of: '2025-03-01T00:00:00Z',
        },
        feature_manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
        reader: { model: 'fixture-reader', knowledge_cutoff: '2026-01-06' },
        threshold: {
          probability: SCORES_FIXTURE_THRESHOLD,
          method: 'fixture',
          sample_rows: 100,
          population_rows: 1000,
          repositories: 12,
        },
        scikit_learn_version: '0.0.0',
      },
      spend: {
        cap_usd: 1,
        actual_usd: 0,
        window_usd: 0.1,
        pricing: 'batch',
        reservation_usd_per_row: 0.0375,
      },
    } as Record<string, any>, // eslint-disable-line @typescript-eslint/no-explicit-any -- see above
    rows: ranked.map(
      (row, i): Record<string, unknown> => ({
        pr_number: row.pr_number,
        merge_sha: row.merge_sha,
        as_of: row.as_of,
        probability: row.probability,
        flagged: row.flagged ?? row.probability >= SCORES_FIXTURE_THRESHOLD,
        within_repo_rank: i + 1,
        model_answer_obtained: row.model_answer_obtained ?? true,
      }),
    ),
  };
  edit?.(value);
  const scores = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
  return {
    scores,
    scores_sha256: createHash('sha256').update(scores).digest('hex'),
    target: 'cr-0.2.0',
    horizon_days: 30,
  };
}

/** The threshold HOK-3659 set for the fine-tuned model. Never 0.2.0's 0.0508. */
export const FINE_TUNED_FIXTURE_THRESHOLD = 0.041633065809281465;

/**
 * A scores file as the fine-tuned scorer writes it (HOK-3722): no reader, a text input
 * contract, the training-overlap check and list-price spend. Scores are made up.
 */
export function fineTunedScoresFixture(
  repo: string,
  rows: readonly ScoresFixtureRow[],
  edit?: Parameters<typeof scoresFixture>[2],
) {
  return scoresFixture(repo, rows, (value) => {
    const model = value.header.model as Record<string, unknown>;
    delete model.recipe_sha256;
    delete model.feature_manifest_version;
    delete model.scikit_learn_version;
    delete model.training_rows;
    Object.assign(model, {
      model_version: 'rework-risk/0.3.0',
      kind: 'fine_tuned',
      base_model: 'fixture/base-model',
      base_model_released: '2026-11-20',
      seeds: [0, 1, 2],
      aggregation: 'mean_log_odds',
      input_contract: FINE_TUNED_INPUT_CONTRACT,
      reader: null,
      threshold: {
        probability: FINE_TUNED_FIXTURE_THRESHOLD,
        source: 'fixture',
      },
    });
    Object.assign(value.header, {
      schema_version: FINE_TUNED_SCORES_SCHEMA,
      training_repository_count: 188,
      training_overlap: { checked: true, in_training: false },
      visibility: 'public',
      consent: null,
      not_scored: {},
      spend: {
        cap_usd: 1,
        actual_usd: 0.0078,
        window_usd: 0.0078,
        pricing: 'list',
        usd_per_mtok: 0.15,
        rows_scored: rows.length,
        usd_per_pr: rows.length ? 0.0078 / rows.length : 0,
        reservation_usd_per_row: 0,
      },
    });
    for (const row of value.rows)
      row.flagged = (row.probability as number) >= FINE_TUNED_FIXTURE_THRESHOLD;
    edit?.(value);
  });
}

/** A membership check over a fixed list of repos. */
export const membershipOf = (...repos: string[]) => ({
  size: repos.length,
  has: (repo: string) =>
    repos.map((r) => r.toLowerCase()).includes(repo.toLowerCase()),
});
