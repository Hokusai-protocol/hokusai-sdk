# Retrospective scorer adapter (HOK-2826 step 3)

**Status: fixture-only.** The adapter scores synthetic `data_origin: fixture`
artifacts, and the report scan calls it when an artifact is pinned
([retrospective-scan.md](retrospective-scan.md)). No head runs inside the
scanner (HOK-2825), so no predictive number comes from this adapter.
`rework-risk/0.2.0` is scored outside the scanner and enters through
`precomputed.ts`, which returns the same value this adapter does
([scored-report.md](scored-report.md)).

- Code: `packages/scan/src/retrospective/scorer.ts`
- Exports: `loadRetrospectiveScorer`, `scoreRetrospective` in `@hokusai/scan`
- Inputs: the merge-time evidence rows from `collectMergeEvidence`
  ([scan-boundary.md](scan-boundary.md))
- Output: an internal value, not an `arbiter_report/v2` payload
  ([report-contract-v2.md](report-contract-v2.md)). Step 4 builds results from
  it.

## What it does

`loadRetrospectiveScorer` takes the artifact bytes, the split manifest bytes,
the repo's GitHub repository ID, and what the scan was pinned to: the artifact
digest, the target and the horizon. It returns a scorer whose threshold is fixed, or `unavailable`.

`scoreRetrospective` loads and then scores. The result is one of:

- `ok`: a `RetrospectiveHeadV2`, its `RetrospectiveCalibrationV2` objects, and
  for each PR exactly one `PrPredictionV2` per available calibration. A
  prediction is `scored`, or `not_scored` or `excluded` with a reason.
- `unavailable`: `RETROSPECTIVE_UNAVAILABLE_REASONS` plus the specific checks
  that failed. It carries no scores.

The module is pure. The caller supplies the bytes, so scoring reads no file,
clock or network, and the same inputs give the same scores and flags.

## Load checks

Any failed check means no predictive claim.

| Check                                                      | Fails when                                                                                                                                                                | Reason                 |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `artifact_missing`                                         | No artifact was supplied                                                                                                                                                  | `no_artifact`          |
| `digest_mismatch`                                          | The bytes don't hash to the pinned digest. Nothing in the artifact is read before this passes                                                                             | `artifact_unverified`  |
| `artifact_malformed`                                       | The envelope has a missing, extra or mistyped field                                                                                                                       | `artifact_unverified`  |
| `runtime_unsupported`                                      | No runtime executes the format, or the runtime may not score an artifact of that origin                                                                                   | `artifact_unverified`  |
| `feature_contract_mismatch`                                | The contract isn't `rr-merge-features/1.0.0`, or an input is unknown, repeated, a segment column or of the wrong kind                                                     | `artifact_unverified`  |
| `preprocessing_mismatch`                                   | The artifact declares preprocessing other than the adapter's, or an input kind it can't encode                                                                            | `artifact_unverified`  |
| `score_direction_mismatch`                                 | The direction isn't `higher_is_riskier`                                                                                                                                   | `artifact_unverified`  |
| `model_invalid`                                            | The runtime rejects the model for its declared inputs                                                                                                                     | `artifact_unverified`  |
| `target_mismatch`, `horizon_mismatch`                      | The artifact's target or horizon differs from the scan's, or isn't one the report supports                                                                                | `target_not_supported` |
| `training_provenance_invalid`                              | Training provenance is missing or unreadable, the training labels weren't mature when read, or labels post-date `trained_at`                                              | `provenance_invalid`   |
| `threshold_provenance_invalid`                             | The threshold isn't a fixed `gte` value in range, or its fit has no provenance, names another split manifest, used labels that weren't mature, or post-dates `trained_at` | `provenance_invalid`   |
| `split_manifest_missing`, `split_manifest_digest_mismatch` | No split manifest was supplied, or it isn't the one the artifact names by hash                                                                                            | `provenance_invalid`   |
| `split_manifest_malformed`, `split_manifest_inconsistent`  | The manifest can't be read, or its corpus, dataset version, repo count or cutoffs differ from the artifact's                                                              | `provenance_invalid`   |
| `repo_identity_missing`                                    | No valid GitHub repository ID was supplied, so membership can't be checked                                                                                                | `provenance_invalid`   |
| `split_unsupported`                                        | The artifact doesn't allow the split this repo needs                                                                                                                      | `provenance_invalid`   |

## Membership and the cutoff

Membership is keyed on GitHub's stable repository ID (`databaseId`), not on
owner/name. A repo keeps its ID when it is renamed or transferred, so a
training repo is still recognised under a new name. A different repo that
later takes the old name has a different ID and is not confused with it.

The split manifest lists salted hashes of repository IDs (`hashRepoId`) for
the training, tuning and calibration sets. The scorer input takes the ID as
`repo.database_id`. A missing or invalid ID fails closed with
`repo_identity_missing`. The adapter derives the split; the caller can't
choose it.

- **Leave-repo-out:** the repo is in none of the three sets.
- **Time split:** the repo is in at least one. Only PRs merged after
  `labels_observed_by` are scored. Earlier PRs are excluded as
  `merged_before_split`.

The head's `labels_observed_by` and `rows_merged_before` are the later of the
training values and the threshold fit's values. A threshold fitted on later
labels moves the cutoff later.

## Label maturity

Labels must have been mature when they were read:
`rows_merged_before + horizon_days <= labels_observed_by`. The newest row then
had its full horizon to be reworked before its label was taken. The rule
applies to the training rows (`training_provenance_invalid`) and to the
threshold fit's rows (`threshold_provenance_invalid`), using the horizon the
artifact declares. Exactly the horizon passes; one day short fails.

## Per-PR states

| State                                   | When                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `excluded: merged_before_split`         | Time split, and the PR merged at or before the cutoff                                                                    |
| `excluded: dependency_bot`              | The artifact's cohort excludes dependency bots and the PR is one                                                         |
| `not_scored: missing_merge_time_inputs` | No evidence row, an ambiguous row, an input that is null with no declared imputation, or an unknown dependency-bot state |
| `not_scored: unsupported_input`         | An input has the wrong type, the merge time can't be read, or the score is out of range                                  |
| `scored`                                | Otherwise. `flagged` is `score >= threshold`, using the validator's own rule                                             |

The scorer reads only the columns the artifact declares. Other columns in an
evidence row, including label-side ones, can't change a score.

## Placeholders until HOK-2825

These exist so the checks can be built and tested. HOK-2825 replaces them.

- The artifact envelope (`hokusai-head-artifact/fixture-1`) and split manifest
  (`hokusai-split-manifest/fixture-1`) formats.
- The `fixture-linear` runtime, a synthetic logistic model. It refuses any
  artifact that isn't `data_origin: fixture`. A real format is added as another
  `ScorerRuntime`.
- The `numeric-impute` preprocessing.

The repo-calibrated variant is always unavailable here, with the reason
`local_calibration_undefined`. That is step 5, and it waits on HOK-2824.
