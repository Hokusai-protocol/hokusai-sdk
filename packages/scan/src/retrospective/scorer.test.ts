import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RETROSPECTIVE_UNAVAILABLE_REASONS,
  isFlaggedAtThreshold,
  validateArbiterReportV2,
} from '@hokusai/core';
import { reportDraftFixtures } from '../../../core/src/fixtures/arbiter-report.js';
import { buildReportV2Fixture } from '../../../core/src/fixtures/arbiter-report-v2.js';
import type { PrEvidence } from '../corpus/features.js';
import { collectMergeEvidence } from '../orchestrate/merge-evidence.js';
import { wilsonInterval } from '../report/stats.js';
import { applyReportSuppression } from '../report/suppression.js';
import { hashRepo } from '../repo-identity.js';
import type { GitRunner } from '../survival-labeller.js';
import {
  FIXTURE_THRESHOLD,
  fixtureBundle,
  fixtureEvidenceRow,
  fixtureInputs,
  fixtureMergeSha,
  sha256Hex,
  type FixtureBundleOptions,
} from './scorer-fixtures.js';
import {
  SCORER_LOAD_CHECKS,
  loadRetrospectiveScorer,
  scoreRetrospective,
  type RetrospectiveScoring,
  type RetrospectiveScoringOk,
  type ScorablePr,
  type ScorerLoadCheck,
} from './scorer.js';

const pr = (n: number, merged_at = '2026-06-01T00:00:00Z'): ScorablePr => ({
  pr_number: n,
  merge_sha: fixtureMergeSha(n),
  merged_at,
});
const COHORT = Array.from({ length: 40 }, (_, i) => pr(i + 1));
const EVIDENCE = COHORT.map((p, i) =>
  fixtureEvidenceRow(p.pr_number, fixtureInputs(i)),
);
const run = (
  options: FixtureBundleOptions = {},
  prs = COHORT,
  evidence = EVIDENCE,
): RetrospectiveScoring =>
  scoreRetrospective({ ...fixtureBundle(options), prs, evidence });
const ok = (result: RetrospectiveScoring): RetrospectiveScoringOk => {
  if (result.status !== 'ok')
    throw new Error(`expected ok, got ${result.failed_checks.join(',')}`);
  return result;
};
/** No predictive claim: typed reasons, the failed check, and nothing that holds a score. */
const expectNoClaim = (
  result: RetrospectiveScoring,
  check: ScorerLoadCheck,
) => {
  expect(result).toEqual({
    status: 'unavailable',
    reasons: [SCORER_LOAD_CHECKS[check]],
    failed_checks: [check],
  });
  for (const key of ['head', 'calibrations', 'prs'])
    expect(result).not.toHaveProperty(key);
};
const only = (result: RetrospectiveScoringOk, n: number) =>
  result.prs.find((p) => p.pr_number === n)!.predictions[0]!;

describe('retrospective scorer: scoring', () => {
  it('scores each PR once per available calibration, and flags exactly at the threshold', () => {
    const result = ok(run());
    const available = result.calibrations.filter(
      (c) => c.status === 'available',
    );
    expect(available.map((c) => c.calibration_ref)).toEqual(['portable']);
    expect(available[0]!.threshold).toEqual({
      value: FIXTURE_THRESHOLD,
      comparison: 'gte',
    });
    expect(
      result.calibrations.find((c) => c.kind === 'repo_calibrated'),
    ).toEqual(
      expect.objectContaining({
        status: 'unavailable',
        unavailable_reasons: ['local_calibration_undefined'],
        threshold: null,
      }),
    );
    expect(result.prs.map((p) => p.pr_number)).toEqual(
      COHORT.map((p) => p.pr_number),
    );
    const flags = new Set<boolean>();
    for (const row of result.prs) {
      expect(row.predictions.map((p) => p.calibration_ref)).toEqual(
        available.map((c) => c.calibration_ref),
      );
      const p = row.predictions[0]!;
      expect(p.status).toBe('scored');
      expect(p.flagged).toBe(p.score! >= FIXTURE_THRESHOLD);
      expect(p.flagged).toBe(
        isFlaggedAtThreshold(p.score!, available[0]!.threshold!),
      );
      flags.add(p.flagged!);
    }
    // The fixture cohort lands on both sides of the threshold, so the rule is exercised both ways.
    expect(flags).toEqual(new Set([true, false]));
  });

  it('flags a score exactly equal to the threshold', () => {
    // intercept 0 with zero weights scores exactly 0.5.
    const result = ok(
      run({
        artifact: (a) => {
          a.model = { intercept: 0, weights: [0, 0, 0, 0] };
        },
      }),
    );
    expect(only(result, 1)).toMatchObject({ score: 0.5, flagged: true });
  });

  it('describes a repo outside every set as leave-repo-out', () => {
    const { head, data_origin } = ok(run());
    expect(data_origin).toBe('fixture');
    expect(head.training).toMatchObject({
      repo_membership: 'excluded',
      split: 'leave_repo_out',
    });
    expect(head).toMatchObject({
      target: 'cr-0.2.0',
      horizon_days: 30,
      score_direction: 'higher_is_riskier',
      feature_contract: { id: 'rr-merge-features', version: '1.0.0' },
    });
  });

  it('gives a typed reason, and no score, to PRs it cannot score', () => {
    const evidence = [
      fixtureEvidenceRow(1, fixtureInputs(1)),
      fixtureEvidenceRow(2, {
        ...fixtureInputs(2),
        'feature.process.review_count': null,
      }),
      fixtureEvidenceRow(3, {
        ...fixtureInputs(3),
        'segment.author.dependency_bot': true,
      }),
      fixtureEvidenceRow(4, {
        ...fixtureInputs(4),
        'segment.author.dependency_bot': null,
      }),
      fixtureEvidenceRow(5, {
        ...fixtureInputs(5),
        'feature.shape.loc_touched': 'many',
      }),
      fixtureEvidenceRow(6, {
        ...fixtureInputs(6),
        'feature.shape.loc_touched': 1.5,
      }),
      // An input with a declared imputation is still scored when null.
      fixtureEvidenceRow(7, {
        ...fixtureInputs(7),
        'feature.history.newest_file_age_days': null,
      }),
      fixtureEvidenceRow(9, fixtureInputs(9)),
      fixtureEvidenceRow(10, fixtureInputs(10)),
      fixtureEvidenceRow(10, fixtureInputs(11)),
    ];
    const prs = [1, 2, 3, 4, 5, 6, 7, 8, 10].map((n) => pr(n));
    prs.push({ ...pr(9), merged_at: 'last tuesday' });
    const result = ok(run({}, prs, evidence));
    const state = (n: number) => {
      const p = only(result, n);
      expect(p.score === null).toBe(p.status !== 'scored');
      expect(p.flagged === null).toBe(p.status !== 'scored');
      return [p.status, p.reason];
    };
    expect(state(1)).toEqual(['scored', null]);
    expect(state(2)).toEqual(['not_scored', 'missing_merge_time_inputs']);
    expect(state(3)).toEqual(['excluded', 'dependency_bot']);
    expect(state(4)).toEqual(['not_scored', 'missing_merge_time_inputs']);
    expect(state(5)).toEqual(['not_scored', 'unsupported_input']);
    expect(state(6)).toEqual(['not_scored', 'unsupported_input']);
    expect(state(7)).toEqual(['scored', null]);
    // No evidence row, an unreadable merge time, and two rows for one PR.
    expect(state(8)).toEqual(['not_scored', 'missing_merge_time_inputs']);
    expect(state(9)).toEqual(['not_scored', 'unsupported_input']);
    expect(state(10)).toEqual(['not_scored', 'missing_merge_time_inputs']);
  });

  it('rejects a duplicate PR instead of scoring it twice', () => {
    expect(() => run({}, [pr(1), pr(1)])).toThrow(TypeError);
  });
});

describe('retrospective scorer: no predictive claim', () => {
  it('known training row: a repo in any set is time-split, and its training-era PRs are never scored', () => {
    for (const memberOf of ['training', 'tuning', 'calibration'] as const) {
      const prs = [
        pr(1, '2025-12-01T00:00:00Z'), // a training row
        pr(2, '2026-02-15T00:00:00Z'), // exactly at the cutoff
        pr(3, '2026-02-15T00:00:01Z'), // first instant after it
      ];
      const result = ok(run({ memberOf }, prs));
      expect(result.head.training).toMatchObject({
        repo_membership: 'included',
        split: 'time_split',
      });
      for (const n of [1, 2])
        expect(only(result, n)).toEqual({
          calibration_ref: 'portable',
          status: 'excluded',
          reason: 'merged_before_split',
          score: null,
          flagged: null,
        });
      expect(only(result, 3).status).toBe('scored');
    }
  });

  it('known training row: no claim when the artifact allows only leave-repo-out', () => {
    expectNoClaim(
      run({
        memberOf: 'training',
        artifact: (a) => {
          a.training.supported_splits = ['leave_repo_out'];
        },
      }),
      'split_unsupported',
    );
  });

  it('overlapping labels: the cutoff is the latest label the head or its threshold saw', () => {
    // Training labels were read on 02-01, the threshold's on 02-15.
    const between = [pr(1, '2026-02-10T00:00:00Z')];
    const result = ok(run({ memberOf: 'training' }, between));
    expect(result.head.training.labels_observed_by).toBe(
      '2026-02-15T00:00:00Z',
    );
    expect(result.head.training.rows_merged_before).toBe(
      '2026-01-15T00:00:00Z',
    );
    expect(only(result, 1).reason).toBe('merged_before_split');
    // With a threshold fitted no later than training, the same PR is scored.
    const earlier = ok(
      run(
        {
          memberOf: 'training',
          artifact: (a) => {
            a.calibration.fit.rows_merged_before = '2026-01-01T00:00:00Z';
            a.calibration.fit.labels_observed_by = '2026-02-01T00:00:00Z';
          },
        },
        between,
      ),
    );
    expect(only(earlier, 1).status).toBe('scored');
  });

  it('overlapping labels: cutoffs that cannot be true give no claim', () => {
    // Training rows merged after their labels were read.
    expectNoClaim(
      run({
        artifact: (a) => {
          a.training.rows_merged_before = '2026-02-02T00:00:00Z';
        },
        split: (m) => {
          m.rows_merged_before = '2026-02-02T00:00:00Z';
        },
      }),
      'training_provenance_invalid',
    );
    // Labels read after the artifact was finalised.
    expectNoClaim(
      run({
        artifact: (a) => {
          a.trained_at = '2026-01-20T00:00:00Z';
        },
      }),
      'training_provenance_invalid',
    );
    // A threshold fitted on labels read after the artifact was finalised.
    expectNoClaim(
      run({
        artifact: (a) => {
          a.calibration.fit.labels_observed_by = '2026-04-01T00:00:00Z';
        },
      }),
      'threshold_provenance_invalid',
    );
    // A threshold with no fit provenance, or one fitted against another split manifest.
    expectNoClaim(
      run({
        artifact: (a) => {
          a.calibration.fit = null;
        },
      }),
      'threshold_provenance_invalid',
    );
    expectNoClaim(
      run({
        artifact: (a) => {
          a.calibration.fit.split_manifest_sha256 = 'c'.repeat(64);
        },
      }),
      'threshold_provenance_invalid',
    );
    expectNoClaim(
      run({
        artifact: (a) => {
          a.training.labels_observed_by = 'unknown';
        },
      }),
      'training_provenance_invalid',
    );
  });

  it('incompatible target: a head is never scored against a target or horizon it does not declare', () => {
    expectNoClaim(
      run({
        artifact: (a) => {
          a.target = 'cr-0.1.0';
        },
      }),
      'target_mismatch',
    );
    // A survival-trained head is not a corrective-rework head, even if the scan asks for it.
    const survival = fixtureBundle({
      artifact: (a) => {
        a.target = 'survival';
      },
    });
    expectNoClaim(
      scoreRetrospective({
        ...survival,
        expected: { ...survival.expected, target: 'survival' },
        prs: COHORT,
        evidence: EVIDENCE,
      }),
      'target_mismatch',
    );
    expectNoClaim(
      run({
        artifact: (a) => {
          a.horizon_days = 14;
        },
      }),
      'horizon_mismatch',
    );
  });

  it('forged split manifest: any manifest other than the one the artifact names gives no claim', () => {
    const member = fixtureBundle({ memberOf: 'training' });
    // The repo is a training repo. Swap in a manifest that leaves it out.
    const forged = fixtureBundle().splitManifest;
    expectNoClaim(
      scoreRetrospective({
        ...member,
        splitManifest: forged,
        prs: COHORT,
        evidence: EVIDENCE,
      }),
      'split_manifest_digest_mismatch',
    );
    // Re-pointing the artifact at the forged manifest changes the artifact's own digest.
    const repointed = JSON.parse(new TextDecoder().decode(member.artifact)) as {
      training: { split_manifest_sha256: string };
    };
    repointed.training.split_manifest_sha256 = sha256Hex(forged);
    expectNoClaim(
      scoreRetrospective({
        ...member,
        artifact: new TextEncoder().encode(JSON.stringify(repointed)),
        splitManifest: forged,
        prs: COHORT,
        evidence: EVIDENCE,
      }),
      'digest_mismatch',
    );
    expectNoClaim(
      scoreRetrospective({
        ...member,
        splitManifest: null,
        prs: COHORT,
        evidence: EVIDENCE,
      }),
      'split_manifest_missing',
    );
  });

  it('forged split manifest: a manifest that disagrees with the artifact gives no claim', () => {
    // Correctly hashed, but it lists fewer repos than the artifact says it trained on.
    expectNoClaim(
      run({
        artifact: (a) => {
          a.training.repo_count += 1;
        },
      }),
      'split_manifest_inconsistent',
    );
    expectNoClaim(
      run({
        split: (m) => {
          m.labels_observed_by = '2026-01-20T00:00:00Z';
        },
      }),
      'split_manifest_inconsistent',
    );
    expectNoClaim(
      run({
        split: (m) => {
          m.dataset_version = '2.0.0';
        },
      }),
      'split_manifest_inconsistent',
    );
    expectNoClaim(
      run({
        split: (m) => {
          m.repo_hash_salt = '';
        },
      }),
      'split_manifest_malformed',
    );
    expectNoClaim(
      run({
        split: (m) => {
          delete m.repos.calibration;
        },
      }),
      'split_manifest_malformed',
    );
  });

  it('gives no claim without a stable repository ID', () => {
    // A name is not an identity: without the ID, membership cannot be checked.
    for (const repo of [
      { database_id: null },
      { database_id: 0 },
      { database_id: -4242 },
      { database_id: 42.5 },
      { database_id: '4242' },
      { owner: 'example', name: 'repo' },
      undefined,
    ])
      expectNoClaim(
        scoreRetrospective({
          ...fixtureBundle({ memberOf: 'training' }),
          repo: repo as never,
          prs: COHORT,
          evidence: EVIDENCE,
        }),
        'repo_identity_missing',
      );
  });

  it('known training row: a training repo that has since been renamed is still time-split', () => {
    // The head trained on this repo under its old name. It has since been transferred and renamed.
    const atTraining = { name: 'old-org/old-name', database_id: 778899 };
    const today = { name: 'new-org/new-name', database_id: 778899 };
    // A name-keyed manifest would not recognise it.
    expect(hashRepo('salt', today.name)).not.toBe(
      hashRepo('salt', atTraining.name),
    );
    const bundle = fixtureBundle({ repo: atTraining, memberOf: 'training' });
    const prs = [pr(1, '2025-12-01T00:00:00Z'), pr(2, '2026-06-01T00:00:00Z')];
    const result = ok(
      scoreRetrospective({
        ...bundle,
        repo: { database_id: today.database_id },
        prs,
        evidence: EVIDENCE,
      }),
    );
    expect(result.head.training).toMatchObject({
      repo_membership: 'included',
      split: 'time_split',
    });
    // Its training-era PR is not scored as out-of-sample.
    expect(only(result, 1)).toMatchObject({
      status: 'excluded',
      reason: 'merged_before_split',
      score: null,
    });
    expect(only(result, 2).status).toBe('scored');
    // A different repo that later took the old name is a different repo.
    const squatter = ok(
      scoreRetrospective({
        ...bundle,
        repo: { database_id: 112233 },
        prs,
        evidence: EVIDENCE,
      }),
    );
    expect(squatter.head.training).toMatchObject({
      repo_membership: 'excluded',
      split: 'leave_repo_out',
    });
  });

  it('label maturity: training rows need the full horizon before their labels are read', () => {
    // Labels were read on 02-01 and the horizon is 30 days.
    const training = (rows: string) =>
      run({
        artifact: (a) => {
          a.training.rows_merged_before = rows;
          // Keep the threshold fit valid, so only the training check is under test.
          a.calibration.fit.rows_merged_before = '2026-01-01T00:00:00Z';
        },
        split: (m) => {
          m.rows_merged_before = rows;
        },
      });
    // Exactly the horizon: 01-02 + 30 days = 02-01.
    expect(ok(training('2026-01-02T00:00:00Z')).head.training).toMatchObject({
      rows_merged_before: '2026-01-02T00:00:00Z',
      labels_observed_by: '2026-02-15T00:00:00Z',
    });
    // One day short.
    expectNoClaim(
      training('2026-01-03T00:00:00Z'),
      'training_provenance_invalid',
    );
  });

  it('label maturity: the threshold fit needs the full horizon too', () => {
    // The fit's labels were read on 02-15.
    const fit = (rows: string) =>
      run({
        artifact: (a) => {
          a.calibration.fit.rows_merged_before = rows;
        },
      });
    // Exactly the horizon: 01-16 + 30 days = 02-15.
    expect(
      ok(fit('2026-01-16T00:00:00Z')).head.training.rows_merged_before,
    ).toBe('2026-01-16T00:00:00Z');
    // One day short.
    expectNoClaim(fit('2026-01-17T00:00:00Z'), 'threshold_provenance_invalid');
  });

  it('label maturity: judged against the horizon the artifact declares', () => {
    // 31 days of maturity is enough for a 30-day head, not for a 60-day one.
    const sixty = fixtureBundle({
      artifact: (a) => {
        a.horizon_days = 60;
      },
    });
    const result = scoreRetrospective({
      ...sixty,
      expected: { ...sixty.expected, horizon_days: 60 },
      prs: COHORT,
      evidence: EVIDENCE,
    });
    expect(result).toMatchObject({
      status: 'unavailable',
      reasons: ['provenance_invalid'],
      failed_checks: ['training_provenance_invalid'],
    });
  });

  it.each<[string, ScorerLoadCheck, (a: Loose) => void]>([
    [
      'another feature contract',
      'feature_contract_mismatch',
      (a: Loose) => (a.feature_contract.id = 'candidate-features'),
    ],
    [
      'another contract version',
      'feature_contract_mismatch',
      (a: Loose) => (a.feature_contract.version = '2.0.0'),
    ],
    [
      'a label-side column as an input',
      'feature_contract_mismatch',
      (a: Loose) => (a.inputs[0].name = 'corrective'),
    ],
    [
      'a segment column as an input',
      'feature_contract_mismatch',
      (a: Loose) =>
        (a.inputs[1] = {
          name: 'segment.ci.checks_failed_by_merge',
          kind: 'integer',
          impute: null,
        }),
    ],
    [
      'an input declared with the wrong kind',
      'feature_contract_mismatch',
      (a: Loose) => (a.inputs[2].kind = 'integer'),
    ],
    [
      'a repeated input',
      'feature_contract_mismatch',
      (a: Loose) => {
        a.inputs[1] = { ...a.inputs[0] };
      },
    ],
    [
      'other preprocessing',
      'preprocessing_mismatch',
      (a: Loose) => (a.preprocessing.version = '2.0.0'),
    ],
    [
      'an input kind preprocessing cannot encode',
      'preprocessing_mismatch',
      (a: Loose) =>
        (a.inputs[0] = {
          name: 'feature.content.diff_sha256',
          kind: 'content_sha256',
          impute: null,
        }),
    ],
    [
      'the opposite score direction',
      'score_direction_mismatch',
      (a: Loose) => (a.score_direction = 'higher_is_safer'),
    ],
    [
      'a model that does not fit its inputs',
      'model_invalid',
      (a: Loose) => {
        a.model.weights.pop();
      },
    ],
    [
      'an unknown format',
      'runtime_unsupported',
      (a: Loose) => (a.artifact_format = 'onnx'),
    ],
    [
      'a fixture runtime asked to score a non-fixture artifact',
      'runtime_unsupported',
      (a: Loose) => (a.data_origin = 'scan'),
    ],
    [
      'an undeclared field',
      'artifact_malformed',
      (a: Loose) => (a.labels = []),
    ],
    ['no cohort policy', 'artifact_malformed', (a: Loose) => delete a.cohort],
    [
      'a threshold that is not a fixed gte comparison',
      'threshold_provenance_invalid',
      (a: Loose) => (a.calibration.threshold.comparison = 'top_decile'),
    ],
    [
      'a threshold outside the score range',
      'threshold_provenance_invalid',
      (a: Loose) => (a.calibration.threshold.value = 1.5),
    ],
  ])('gives no claim for %s', (_name, check, artifact) => {
    expectNoClaim(run({ artifact }), check);
  });

  it('gives no claim without an artifact, or with bytes that are not the pinned ones', () => {
    const bundle = fixtureBundle();
    const input = { prs: COHORT, evidence: EVIDENCE };
    expectNoClaim(
      scoreRetrospective({ ...bundle, ...input, artifact: null }),
      'artifact_missing',
    );
    const tampered = bundle.artifact.slice();
    tampered[tampered.length - 2]! ^= 1;
    expectNoClaim(
      scoreRetrospective({ ...bundle, ...input, artifact: tampered }),
      'digest_mismatch',
    );
    expectNoClaim(
      scoreRetrospective({
        ...bundle,
        ...input,
        expected: { ...bundle.expected, artifact_sha256: 'unpinned' },
      }),
      'digest_mismatch',
    );
    const garbage = new TextEncoder().encode('not json');
    expectNoClaim(
      scoreRetrospective({
        ...bundle,
        ...input,
        artifact: garbage,
        expected: { ...bundle.expected, artifact_sha256: sha256Hex(garbage) },
      }),
      'artifact_malformed',
    );
  });

  it('reports every failed check, each mapped to a contract reason', () => {
    const result = run({
      artifact: (a) => {
        a.target = 'cr-0.1.0';
        a.score_direction = 'higher_is_safer';
        a.trained_at = 'never';
      },
    });
    expect(result).toEqual({
      status: 'unavailable',
      reasons: [
        'artifact_unverified',
        'target_not_supported',
        'provenance_invalid',
      ],
      failed_checks: [
        'score_direction_mismatch',
        'target_mismatch',
        'training_provenance_invalid',
      ],
    });
    for (const reason of Object.values(SCORER_LOAD_CHECKS))
      expect(RETROSPECTIVE_UNAVAILABLE_REASONS).toContain(reason);
  });
});

describe('retrospective scorer: fixed threshold and determinism', () => {
  it('fixes the threshold at load: scoring takes none, and the loaded head cannot be changed', () => {
    const scorer = loadRetrospectiveScorer(fixtureBundle());
    if (scorer.status !== 'ok') throw new Error('expected a scorer');
    expect(scorer.score.length).toBe(2);
    const portable = scorer.calibrations[0]!;
    expect(() => {
      (portable.threshold as { value: number }).value = 0;
    }).toThrow(TypeError);
    expect(() => {
      (scorer.head.training as { split: string }).split = 'leave_repo_out';
    }).toThrow(TypeError);
    // The cohort being evaluated has no effect on any PR's score or flag.
    const all = scorer.score(COHORT, EVIDENCE);
    for (const p of COHORT.slice(0, 5)) {
      const alone = scorer.score([p], EVIDENCE);
      expect(alone.prs[0]).toEqual(
        all.prs.find((row) => row.pr_number === p.pr_number),
      );
      expect(alone.calibrations).toEqual(all.calibrations);
    }
  });

  it('gives identical scores and flags on repeated runs', () => {
    const first = run();
    expect(JSON.stringify(run())).toBe(JSON.stringify(first));
    // Evidence order is not an input.
    expect(run({}, COHORT, [...EVIDENCE].reverse())).toEqual(first);
    const member = run({ memberOf: 'calibration' });
    expect(JSON.stringify(run({ memberOf: 'calibration' }))).toBe(
      JSON.stringify(member),
    );
  });

  it('reads no clock, randomness, file or network', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./scorer.ts', import.meta.url)),
      'utf8',
    );
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports.sort()).toEqual([
      '../orchestrate/merge-evidence.js',
      '../repo-identity.js',
      '@hokusai/core',
      'node:crypto',
    ]);
    // The evidence module is a type-only import, so none of its I/O is loaded.
    expect(source).toMatch(
      /import type \{ MergeEvidenceRow \} from '..\/orchestrate\/merge-evidence.js'/,
    );
    expect(source).not.toMatch(
      /Date\.now|new Date\(|Math\.random|fetch\(|process\.|import\(/,
    );
  });
});

describe('retrospective scorer: merge-time evidence canaries', () => {
  it('ignores columns the artifact does not declare, including label-side ones', () => {
    const base = ok(
      run({}, [pr(1)], [fixtureEvidenceRow(1, fixtureInputs(1))]),
    );
    const canary = ok(
      run(
        {},
        [pr(1)],
        [
          fixtureEvidenceRow(1, {
            ...fixtureInputs(1),
            corrective: true,
            report_outcome: 'reworked',
            'segment.ci.checks_failed_by_merge': 99,
            'feature.process.approvals': 99,
          }),
        ],
      ),
    );
    expect(canary).toEqual(base);
  });

  it('a post-merge canary cannot change a score; a pre-merge control does', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scan-retro-scorer-'));
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      GIT_AUTHOR_DATE: '2026-06-01T00:00:00Z',
      GIT_COMMITTER_DATE: '2026-06-01T00:00:00Z',
    };
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, encoding: 'utf8', env }).trim();
    const runGit: GitRunner = (args) => {
      const result = spawnSync('git', [...args], {
        cwd: dir,
        encoding: 'utf8',
        env,
      });
      return {
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        exitCode: result.status ?? 1,
      };
    };
    try {
      git('init', '-q', '-b', 'main');
      const commit = (file: string, message: string) => {
        writeFileSync(join(dir, file), `${message}\n`);
        git('add', file);
        git('commit', '-q', '-m', message);
        return git('rev-parse', 'HEAD');
      };
      commit('root.txt', 'root');
      const landed = commit('change.txt', 'change (#1)');
      const mergedAt = '2026-06-02T00:00:00Z';
      const review = (id: string, at: string) => ({
        id,
        state: 'COMMENTED',
        submitted_at: at,
        author: 'reviewer',
      });
      const evidence = (extra: Partial<PrEvidence> = {}): PrEvidence => ({
        pr_number: 1,
        created_at: '2026-06-01T00:00:00Z',
        merged_at: mergedAt,
        title: 'title',
        body: 'body',
        head_ref: 'ordinary',
        reviews: [review('r1', '2026-06-01T06:00:00Z')],
        dismissals: [],
        label_events: [],
        renames: [],
        body_edits: [{ at: '2026-06-01T00:00:00Z', body: 'body' }],
        commits: [
          {
            oid: landed,
            message: 'change (#1)',
            author_name: 'Fixture',
            author_email: 'fixture@example.invalid',
            author_login: 'fixture',
          },
        ],
        history_complete: { title: true, body: true },
        ...extra,
      });
      const graphql = (query: string) => {
        if (query.includes('issueCount }'))
          return { search: { issueCount: 1 } };
        if (query.includes('search('))
          return {
            search: {
              issueCount: 1,
              pageInfo: { endCursor: null, hasNextPage: false },
              nodes: [
                {
                  number: 1,
                  url: 'https://github.com/example/repo/pull/1',
                  mergedAt,
                  baseRefName: 'main',
                  headRefOid: landed,
                  title: 'title',
                  body: 'body',
                  mergeCommit: { oid: landed },
                  author: { login: 'fixture', __typename: 'User' },
                  labels: { nodes: [] },
                  closingIssuesReferences: { nodes: [] },
                  commits: { totalCount: 1 },
                },
              ],
            },
          };
        return { repository: {} };
      };
      const prs = [{ pr_number: 1, merge_sha: landed }];
      const scoreWith = (captured: PrEvidence) => {
        const collected = collectMergeEvidence({
          target: {
            owner: 'example',
            repo: 'repo',
            repoDir: dir,
            integrationBranch: 'main',
          },
          runGit,
          graphql,
          from: new Date('2026-05-01T00:00:00Z'),
          to: new Date('2026-07-01T00:00:00Z'),
          prs,
          capture: () => captured,
          captureCi: () => null,
        });
        const result = ok(
          scoreRetrospective({
            ...fixtureBundle(),
            prs: [{ ...prs[0]!, merged_at: mergedAt }],
            evidence: collected.rows,
          }),
        );
        return result.prs[0]!.predictions[0]!;
      };

      const base = scoreWith(evidence());
      expect(base.status).toBe('scored');

      // Everything below happened after the merge.
      commit('later.txt', 'follow-up fix for #1');
      const canary = scoreWith(
        evidence({
          title: 'edited later',
          body: 'edited later',
          reviews: [
            review('r1', '2026-06-01T06:00:00Z'),
            review('r2', '2026-06-03T00:00:00Z'),
            review('r3', '2026-06-04T00:00:00Z'),
          ],
          label_events: [
            {
              at: '2026-06-03T00:00:00Z',
              action: 'added',
              label: 'regression',
            },
          ],
          renames: [
            { at: '2026-06-03T00:00:00Z', from: 'title', to: 'edited later' },
          ],
          body_edits: [
            { at: '2026-06-01T00:00:00Z', body: 'body' },
            { at: '2026-06-03T00:00:00Z', body: 'edited later' },
          ],
        }),
      );
      expect(canary).toEqual(base);

      // The same review, submitted before the merge, is an input and moves the score.
      const control = scoreWith(
        evidence({
          reviews: [
            review('r1', '2026-06-01T06:00:00Z'),
            review('r2', '2026-06-01T12:00:00Z'),
          ],
        }),
      );
      expect(control.status).toBe('scored');
      expect(control.score).not.toBe(base.score);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('retrospective scorer: report integration', () => {
  it.each(['leave_repo_out', 'time_split'] as const)(
    'fixture-only metrics: %s scorer output builds a valid arbiter_report/v2',
    (split) => {
      const v1 = applyReportSuppression(reportDraftFixtures.prediction());
      let scoring: RetrospectiveScoringOk | undefined;
      const report = buildReportV2Fixture(
        v1,
        'retrospective',
        wilsonInterval,
        (prs) => {
          const cohort = prs.map((p) => ({
            ...p,
            merge_sha: fixtureMergeSha(p.pr_number),
          }));
          scoring = ok(
            scoreRetrospective({
              ...fixtureBundle(
                split === 'time_split'
                  ? {
                      memberOf: 'training',
                      // Move the cutoffs into the fixture's window, so its early PRs are training-era.
                      artifact: (a) => {
                        a.training.labels_observed_by = '2026-05-10T12:00:00Z';
                        a.calibration.fit.labels_observed_by =
                          '2026-05-14T12:00:00Z';
                        a.trained_at = '2026-05-15T00:00:00Z';
                      },
                      split: (m) => {
                        m.labels_observed_by = '2026-05-10T12:00:00Z';
                      },
                    }
                  : {},
              ),
              prs: cohort,
              evidence: cohort.map((p, i) =>
                fixtureEvidenceRow(p.pr_number, {
                  ...fixtureInputs(i),
                  ...(i === 40
                    ? { 'segment.author.dependency_bot': true }
                    : {}),
                  ...(i === 41 ? { 'feature.shape.loc_touched': null } : {}),
                }),
              ),
            }),
          );
          return {
            head: scoring.head,
            calibrations: scoring.calibrations,
            predictions: scoring.prs.map((p) => p.predictions),
          };
        },
      );

      // Synthetic artifact, synthetic outcomes: these numbers describe nothing real.
      expect(report.data_origin).toBe('fixture');
      expect(scoring!.data_origin).toBe('fixture');
      const validated = validateArbiterReportV2(report);
      expect(validated.ok ? [] : validated.errors).toEqual([]);

      expect(report.retrospective.heads[0]!.training.split).toBe(split);
      const all = report.retrospective.results.find(
        (r) => r.segment === 'all',
      )!;
      expect(all.calibration_ref).toBe('portable');
      expect(all.counts.scored).toBeGreaterThan(0);
      expect(all.counts.flagged).toBeGreaterThan(0);
      expect(all.counts.flagged).toBeLessThan(all.counts.scored);
      expect(all.excluded).toContainEqual({
        reason: 'dependency_bot',
        count: 1,
      });
      expect(all.not_scored).toEqual([
        { reason: 'missing_merge_time_inputs', count: 1 },
      ]);
      expect(all.excluded.some((e) => e.reason === 'merged_before_split')).toBe(
        split === 'time_split',
      );
    },
  );
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- artifact fixtures are mutated freely to build invalid cases
type Loose = any;
