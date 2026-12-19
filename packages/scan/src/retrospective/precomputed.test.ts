import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadPrecomputedScores, ScoreAfterMergeError } from './precomputed.js';
import {
  FINE_TUNED_FIXTURE_THRESHOLD,
  SCORES_FIXTURE_MODEL_SHA256,
  fineTunedScoresFixture,
  membershipOf,
  scoresFixture,
  type ScoresFixtureRow,
} from './precomputed-fixtures.js';
import type { ScorerLoadCheck } from './scorer.js';

// Synthetic scores only: nothing here is a real model output.

const REPO = 'example/repo';
const sha = (n: number) => String(n).repeat(40);
const MERGED = '2026-02-01T00:00:00Z';
const ROWS: ScoresFixtureRow[] = [
  { pr_number: 1, merge_sha: sha(1), as_of: MERGED, probability: 0.9 },
  { pr_number: 2, merge_sha: sha(2), as_of: MERGED, probability: 0.1 },
  { pr_number: 3, merge_sha: sha(3), as_of: MERGED, probability: 0.5 },
];
const OTHER = membershipOf('corpus/one', 'corpus/two');

type Edit = Parameters<typeof scoresFixture>[2];
const load = (
  edit?: Edit,
  over: Partial<Parameters<typeof loadPrecomputedScores>[0]> = {},
  rows: ScoresFixtureRow[] = ROWS,
) => {
  const { scores, ...expected } = scoresFixture(REPO, rows, edit);
  return loadPrecomputedScores({
    scores,
    expected,
    repo: REPO,
    membership: OTHER,
    ...over,
  });
};
const failedChecks = (result: ReturnType<typeof load>): ScorerLoadCheck[] =>
  result.status === 'ok' ? [] : result.failed_checks;
const cohort = (numbers: number[], mergedAt = MERGED) =>
  numbers.map((n) => ({
    pr_number: n,
    merge_sha: sha(n),
    merged_at: mergedAt,
  }));

describe('precomputed scores: what a valid file becomes', () => {
  const scorer = load();
  if (scorer.status !== 'ok') throw new Error(failedChecks(scorer).join(','));

  it('names the model, its file, the reader and the training cutoffs', () => {
    expect(scorer.data_origin).toBe('scan');
    expect(scorer.head).toMatchObject({
      head_id: 'rework-risk',
      head_version: '0.2.0',
      artifact_sha256: SCORES_FIXTURE_MODEL_SHA256,
      target: 'cr-0.2.0',
      horizon_days: 30,
      reader: { model: 'fixture-reader', knowledge_cutoff: '2026-01-06' },
      training: {
        dataset_sha256: 'e'.repeat(64),
        repo_count: 12,
        repo_membership: 'excluded',
        split: 'leave_repo_out',
        rows_merged_before: '2025-01-15T00:00:00Z',
        labels_observed_by: '2025-03-01T00:00:00Z',
      },
      trained_at: '2025-03-02T00:00:00Z',
    });
    expect(scorer.calibrations.map((c) => [c.kind, c.status])).toEqual([
      ['portable', 'available'],
      ['repo_calibrated', 'unavailable'],
    ]);
    expect(scorer.calibrations[0]!.threshold).toEqual({
      value: 0.5,
      comparison: 'gte',
    });
  });

  it('flags at or above the stored threshold, and nowhere else', () => {
    const out = scorer.score(cohort([1, 2, 3]), []);
    expect(
      out.prs.map((pr) => [
        pr.predictions[0]!.score,
        pr.predictions[0]!.flagged,
      ]),
    ).toEqual([
      [0.9, true],
      [0.1, false],
      [0.5, true],
    ]);
  });

  it('leaves a PR unscored when the file has no score for its landing commit', () => {
    const out = scorer.score(
      [...cohort([4]), { pr_number: 1, merge_sha: sha(7), merged_at: MERGED }],
      [],
    );
    expect(out.prs.map((pr) => pr.predictions[0])).toEqual([
      {
        calibration_ref: 'portable',
        status: 'not_scored',
        reason: 'missing_merge_time_inputs',
        score: null,
        flagged: null,
      },
      {
        calibration_ref: 'portable',
        status: 'not_scored',
        reason: 'missing_merge_time_inputs',
        score: null,
        flagged: null,
      },
    ]);
  });

  it('does not report a score the reader never answered for', () => {
    const fallback = load(undefined, {}, [
      { ...ROWS[0]!, model_answer_obtained: false },
    ]);
    if (fallback.status !== 'ok') throw new Error('expected ok');
    expect(
      fallback.score(cohort([1]), []).prs[0]!.predictions[0],
    ).toMatchObject({
      status: 'not_scored',
      reason: 'missing_merge_time_inputs',
      score: null,
    });
  });

  it('is deterministic and ignores scores for PRs outside the cohort', () => {
    expect(scorer.score(cohort([2]), [])).toEqual(
      scorer.score(cohort([2]), []),
    );
    expect(scorer.score(cohort([2]), []).prs).toHaveLength(1);
  });
});

describe('precomputed scores: leaks', () => {
  it('stops when a score was built for a time after its PR merged', () => {
    const scorer = load(undefined, {}, [
      { ...ROWS[0]!, as_of: '2026-02-01T00:00:01Z' },
    ]);
    if (scorer.status !== 'ok') throw new Error('expected ok');
    expect(() => scorer.score(cohort([1]), [])).toThrow(ScoreAfterMergeError);
    // A score built for an earlier time saw nothing it should not have.
    const early = load(undefined, {}, [
      { ...ROWS[0]!, as_of: '2026-01-31T00:00:00Z' },
    ]);
    if (early.status !== 'ok') throw new Error('expected ok');
    expect(early.score(cohort([1]), []).prs[0]!.predictions[0]!.status).toBe(
      'scored',
    );
  });

  it('never reports a training or held-out repo as unseen', () => {
    const result = load(undefined, {
      membership: membershipOf('Example/Repo'),
    });
    expect(result.status).toBe('unavailable');
    expect(failedChecks(result)).toEqual(['repo_in_training_or_holdout']);
    if (result.status !== 'ok')
      expect(result.reasons).toEqual(['provenance_invalid']);
  });

  it('makes no claim when membership cannot be checked', () => {
    expect(failedChecks(load(undefined, { membership: null }))).toEqual([
      'membership_unverifiable',
    ]);
    expect(
      failedChecks(load(undefined, { membership: membershipOf() })),
    ).toEqual(['membership_unverifiable']);
  });

  it('refuses a file whose own flags do not follow its threshold', () => {
    expect(
      failedChecks(load(undefined, {}, [{ ...ROWS[1]!, flagged: true }])),
    ).toEqual(['scores_flag_mismatch']);
  });
});

describe('precomputed scores: load checks', () => {
  const cases: [
    string,
    ScorerLoadCheck[],
    Edit,
    Partial<Parameters<typeof loadPrecomputedScores>[0]>?,
  ][] = [
    [
      'an incomplete run',
      ['scores_incomplete'],
      (v) => {
        v.header.complete = false;
        v.header.unresolved_readings = 3;
      },
    ],
    [
      'another repo',
      ['scores_repo_mismatch'],
      (v) => {
        v.header.repo = 'other/repo';
      },
    ],
    [
      'the 1.0.0 schema',
      ['runtime_unsupported'],
      (v) => {
        v.header.schema_version = 'rework_risk_scores/1.0.0';
      },
    ],
    [
      'another feature contract',
      ['feature_contract_mismatch'],
      (v) => {
        v.header.model.feature_manifest_version = 'rr-merge-features/9.0.0';
      },
    ],
    [
      'another target',
      ['target_mismatch'],
      (v) => {
        v.header.model.target.definition_version = 'cr-0.1.0';
      },
    ],
    [
      'another horizon',
      ['horizon_mismatch'],
      (v) => {
        v.header.model.target.horizon_days = 14;
      },
    ],
    [
      'no model file hash',
      ['artifact_malformed'],
      (v) => {
        delete v.header.model_file_sha256;
      },
    ],
    [
      'a model fitted before the training cutoffs were recorded',
      ['training_provenance_invalid'],
      (v) => {
        delete v.header.model.training_rows_merged_before;
        delete v.header.model.training_dataset_created_at;
      },
    ],
    [
      'training labels read before they were a full horizon old',
      ['training_provenance_invalid'],
      (v) => {
        v.header.model.training_rows_merged_before = '2025-02-15T00:00:00Z';
      },
    ],
    [
      'labels read after the dataset was assembled',
      ['training_provenance_invalid'],
      (v) => {
        v.header.model.target.label_as_of = '2025-03-03T00:00:00Z';
      },
    ],
    [
      'no reader cutoff',
      ['training_provenance_invalid'],
      (v) => {
        v.header.model.reader.knowledge_cutoff = null;
      },
    ],
    [
      'no threshold',
      ['threshold_provenance_invalid'],
      (v) => {
        v.header.model.threshold.probability = null;
      },
    ],
    [
      'a time split',
      ['split_unsupported'],
      (v) => {
        v.header.split = 'time-split';
      },
    ],
    [
      'a duplicated PR',
      ['artifact_malformed'],
      (v) => {
        v.rows.push({ ...v.rows[0]! });
      },
    ],
    [
      'a probability out of range',
      ['artifact_malformed'],
      (v) => {
        v.rows[0]!.probability = 1.2;
      },
    ],
    [
      'a row with no as_of',
      ['artifact_malformed'],
      (v) => {
        delete v.rows[0]!.as_of;
      },
    ],
  ];
  it.each(cases)('makes no claim from %s', (_name, checks, edit, over) => {
    const result = load(edit, over);
    expect(result.status).toBe('unavailable');
    expect(failedChecks(result)).toEqual(checks);
  });

  it('reads nothing before the bytes match the pinned digest', () => {
    const { scores, ...expected } = scoresFixture(REPO, ROWS);
    const tampered = new TextEncoder().encode('{"header":null}');
    expect(
      failedChecks(
        loadPrecomputedScores({
          scores: tampered,
          expected,
          repo: REPO,
          membership: OTHER,
        }),
      ),
    ).toEqual(['digest_mismatch']);
    expect(
      failedChecks(
        loadPrecomputedScores({
          scores: null,
          expected,
          repo: REPO,
          membership: OTHER,
        }),
      ),
    ).toEqual(['artifact_missing']);
    void scores;
  });

  it('refuses bytes that are not a scores file', () => {
    const scores = new TextEncoder().encode('not json');
    expect(
      failedChecks(
        loadPrecomputedScores({
          scores,
          expected: {
            scores_sha256: createHash('sha256').update(scores).digest('hex'),
            target: 'cr-0.2.0',
            horizon_days: 30,
          },
          repo: REPO,
          membership: OTHER,
        }),
      ),
    ).toEqual(['artifact_malformed']);
  });
});

describe('precomputed scores: every scored PR is accounted for', () => {
  // Five PRs scored. #1 and #4 landed in one commit; #5 merged before the window; #6 landed in a commit the report does not have.
  const rows: ScoresFixtureRow[] = [
    ...ROWS,
    { pr_number: 4, merge_sha: sha(1), as_of: MERGED, probability: 0.8 },
    {
      pr_number: 5,
      merge_sha: sha(5),
      as_of: '2025-01-01T00:00:00Z',
      probability: 0.7,
    },
    { pr_number: 6, merge_sha: sha(6), as_of: MERGED, probability: 0.2 },
  ];
  const loaded = load(undefined, {}, rows);
  if (loaded.status !== 'ok') throw new Error('expected a loaded scores file');
  const window = {
    merged_from: '2026-01-01T00:00:00Z',
    merged_to: '2026-03-01T00:00:00Z',
  };

  it('counts a scored PR without a row under a named reason, flagged ones apart', () => {
    const out = loaded.score(cohort([1, 2, 3]), [], window);
    const all = out.scored_not_reported!.periods.find(
      (p) => p.period === 'all',
    )!;
    expect(all).toEqual({
      period: 'all',
      scored: 6,
      reported: 3,
      not_reported: [
        { reason: 'shared_landing_commit', count: 1 },
        { reason: 'outside_report_window', count: 1 },
        { reason: 'not_in_report', count: 1 },
      ],
      not_reported_flagged: [
        { reason: 'shared_landing_commit', count: 1 },
        { reason: 'outside_report_window', count: 1 },
      ],
    });
    expect(out.scored_not_reported).toMatchObject({
      head_ref: out.head.head_ref,
      calibration_ref: 'portable',
    });
  });

  it('gives the same account for PRs merged after the reader cutoff', () => {
    const cutoff = loaded.head.reader!.knowledge_cutoff;
    const out = loaded.score(cohort([1, 2, 3]), [], window);
    const after = out.scored_not_reported!.periods.find(
      (p) => p.period === 'after_reader_cutoff',
    )!;
    const expected = rows.filter(
      (row) => row.as_of.slice(0, 10) > cutoff,
    ).length;
    expect(after.scored).toBe(expected);
    expect(after.scored).toBe(
      after.reported +
        after.not_reported.reduce((sum, item) => sum + item.count, 0),
    );
  });

  it('leaves only the PR that shared a landing commit once the others have rows', () => {
    const out = loaded.score(
      cohort([1, 2, 3]).concat([
        { pr_number: 5, merge_sha: sha(5), merged_at: MERGED },
        { pr_number: 6, merge_sha: sha(6), merged_at: MERGED },
      ]),
      [],
      window,
    );
    const all = out.scored_not_reported!.periods[0]!;
    expect(all.reported).toBe(5);
    expect(all.not_reported).toEqual([
      { reason: 'shared_landing_commit', count: 1 },
    ]);
  });

  it('does not count a score the reader never answered for as flagged', () => {
    const fallback = load(undefined, {}, [
      ROWS[0]!,
      {
        pr_number: 4,
        merge_sha: sha(1),
        as_of: MERGED,
        probability: 0.8,
        model_answer_obtained: false,
      },
    ]);
    if (fallback.status !== 'ok') throw new Error('expected ok');
    const all = fallback.score(cohort([1]), [], window).scored_not_reported!
      .periods[0]!;
    expect(all.not_reported).toEqual([
      { reason: 'shared_landing_commit', count: 1 },
    ]);
    expect(all.not_reported_flagged).toEqual([]);
  });
});

describe('precomputed scores: the fine-tuned model (HOK-3722)', () => {
  const loadFineTuned = (edit?: Edit, rows: ScoresFixtureRow[] = ROWS) => {
    const { scores, ...expected } = fineTunedScoresFixture(REPO, rows, edit);
    return loadPrecomputedScores({
      scores,
      expected,
      repo: REPO,
      membership: OTHER,
    });
  };

  it('names the model version and no reader, and flags at its own threshold', () => {
    const scorer = loadFineTuned();
    if (scorer.status !== 'ok') throw new Error(failedChecks(scorer).join(','));
    expect(scorer.head).toMatchObject({
      head_id: 'rework-risk',
      head_version: '0.3.0',
      artifact_format: 'rework-risk-tinker-manifest',
      feature_contract: { id: 'jev-state', version: '0.1.0' },
      reader: null,
      training: {
        repo_count: 188,
        repo_membership: 'excluded',
        split: 'leave_repo_out',
      },
    });
    expect(scorer.calibrations[0]!.threshold).toEqual({
      value: FINE_TUNED_FIXTURE_THRESHOLD,
      comparison: 'gte',
    });
    const result = scorer.score(cohort([1, 2, 3]), []);
    expect(result.prs.map((pr) => pr.predictions[0]!.flagged)).toEqual([
      true,
      true,
      true,
    ]);
    // No reader, so no after-cutoff period to account for.
    expect(result.scored_not_reported!.periods.map((p) => p.period)).toEqual([
      'all',
    ]);
  });

  it('never reports a repo the model trained on as unseen', () => {
    for (const overlap of [
      { checked: true, in_training: true },
      { checked: false },
      undefined,
    ])
      expect(
        failedChecks(
          loadFineTuned((v) => {
            v.header.training_overlap = overlap;
          }),
        ),
      ).toContain('repo_in_training_or_holdout');
    expect(
      failedChecks(
        loadPrecomputedScores({
          ...(({ scores, ...expected }) => ({ scores, expected }))(
            fineTunedScoresFixture(REPO, ROWS),
          ),
          repo: REPO,
          membership: membershipOf(REPO),
        }),
      ),
    ).toContain('repo_in_training_or_holdout');
  });

  it('refuses a fine-tuned file that names a reader, and a 0.2.0 file that names none', () => {
    expect(
      failedChecks(
        loadFineTuned((v) => {
          v.header.model.reader = {
            model: 'claude-opus-5-5',
            knowledge_cutoff: '2026-06-30',
          };
        }),
      ),
    ).toContain('artifact_malformed');
    expect(
      failedChecks(
        load((v) => {
          v.header.model.reader = null;
        }),
      ),
    ).toContain('artifact_malformed');
  });

  it("refuses flags that follow 0.2.0's threshold", () => {
    expect(
      failedChecks(
        loadFineTuned(
          (v) => {
            for (const row of v.rows)
              row.flagged = (row.probability as number) >= 0.0508;
          },
          [
            {
              pr_number: 4,
              merge_sha: sha(4),
              as_of: MERGED,
              probability: 0.045,
            },
          ],
        ),
      ),
    ).toContain('scores_flag_mismatch');
  });

  it('refuses another input contract', () => {
    expect(
      failedChecks(
        loadFineTuned((v) => {
          v.header.model.input_contract = 'rr-merge-features/1.0.0';
        }),
      ),
    ).toContain('feature_contract_mismatch');
  });
});
