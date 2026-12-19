# Arbiter report content contract (`arbiter_report/v2`), proposed

**Status: proposed (HOK-2826 step 1, changed by HOK-3552).** v2 is emitted
only on request: `hokusai-scan report --report-v2` and `report-scored`.
`arbiter_report/v1` ([report-contract.md](report-contract.md)) stays the
default until the site (HOK-2828) and the pipeline store (HOK-3217) accept v2,
as the v1 versioning rule requires. Until then the field names below can still
change.

HOK-3552 changed the proposal for a head that reads PR text through a language
model: `heads[].reader`, a `period` on every result, a `base_rate` cell,
`training.dataset_sha256`, and nullable `training.dataset_version` and
`training.split_manifest_sha256`.

- Schema: `packages/core/schemas/arbiter-report.v2.schema.json`
- Types and validator: `validateArbiterReportV2` in `@hokusai/core`
- Fixtures: `fixtures/arbiter/report-v2/`, which has its own `PROVENANCE.json`
  and is kept apart from the vendored v1 directory.
- Check: `pnpm check:arbiter-report` (checks v1 and v2)

## Why a new version

The plan of record asks for things v1 can't carry without losing meaning:

- a separate result for all PRs and for PRs that agents wrote;
- the portable prior next to the repo-calibrated number;
- the target and horizon the model was trained for;
- the cutoffs that make a time split honest.

v1 has room for only one retrospective, one provenance block and one
prediction per PR, so v2 replaces those three fields. Everything else in v1 is
unchanged in v2: repo, scan, coverage, labels, aggregates, cost and
eligibility, with the same schema and the same invariants.

## What changes from v1

| v1                                | v2                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------------------- |
| `retrospective` (one, or null)    | `retrospective.results[]`: one per (target, horizon, calibration, segment, period) |
| `model_provenance` (one, or null) | `retrospective.heads[]` and `retrospective.calibrations[]`                         |
| `prs[].prediction` (one, or null) | `prs[].predictions[]`: one per available calibration, with its eligibility         |
| none                              | `prs[].targets[]`: the outcome per (target, horizon)                               |
| none                              | `prs[].agent_at_merge`: agent attribution from evidence that existed at merge      |
| `policy`                          | adds `min_local_calibration_labels` (null until HOK-2824 defines N)                |

`retrospective` itself is always present. When there's no valid artifact,
`status` is `unavailable`, `unavailable_reasons` says why, and there are no
results or predictions.

## The retrospective

**Heads** identify each scoring artifact:

- `artifact_sha256`, `artifact_format`, and the exact `feature_contract` the
  artifact declares;
- the `target` (a corrective-rework definition such as `cr-0.2.0`) and
  `horizon_days`;
- `score_direction`;
- `reader`: the language model whose reading of each PR feeds the score, and
  its `knowledge_cutoff` (a UTC date). Null when the head uses none, as the
  fine-tuned Rework Risk model does (HOK-3722): it reads the PR itself, and its
  head has only `all`-period results;
- `training` provenance: corpus, dataset version or content hash, repo count, whether this
  repo is in the training data (`repo_membership`), `split` (`leave_repo_out`
  or `time_split`), the split manifest hash (null when the membership list is
  inside the artifact, which `artifact_sha256` covers), `rows_merged_before`
  (the latest training merge) and `labels_observed_by` (when training labels
  were read).

**Calibrations** belong to a head. Each is `portable` or `repo_calibrated`,
and either `available` (with a version and a threshold) or `unavailable` (with
typed reasons). The comparison is fixed: a PR is flagged when its score is ≥
the threshold. An available repo-calibrated result needs `fit` provenance and
`policy.min_local_calibration_labels`. While N is undefined the result is
`unavailable: local_calibration_undefined`. N is never invented.

**Per-PR rows** add three fields:

- `agent_at_merge`;
- `targets`: each with `status` mature, immature or missing, plus `positive`,
  which is null unless mature;
- `predictions`: one per available calibration, each with `status` scored,
  `not_scored` (in the cohort, but inputs are missing) or `excluded` (outside
  the cohort), a reason, and a score and flag only when scored.

**Results** carry:

- counts: eligible, scored, evaluable, flagged, positive, TP, FP, FN, TN;
- reason counts for excluded, unscored and unevaluable PRs;
- four cells with declared denominators: `precision` (n = TP + FP), `recall`
  (n = TP + FN), `flag_rate` (n = scored, including PRs whose outcome isn't
  known yet) and `base_rate` (n = evaluable: the share of scored PRs with a
  known outcome that were reverted or repaired).

**Periods.** Every result has a `period`. `all` covers every PR.
`after_reader_cutoff` covers only PRs merged on a later UTC day than the
head's `reader.knowledge_cutoff`. The reader may have seen earlier PRs, and
what happened to them, in its own training. A head with a reader must give
every result for both periods; a head without one has `all` only.

## One row per landing commit

A report row is a commit that landed on the default branch, with the PR that
commit is attributed to. A file of scores has one row per PR. The two differ
when several PRs land in one commit, for example PRs merged into a feature
branch that later lands as a single merge. The report then has a row for one
of those PRs and none for the others.

This was decided in HOK-3596: the report keeps one row per landing commit, and
counts every scored PR that has no row. Giving each PR its own row, or
attributing every PR to its landing commit's row, were the alternatives. Both
change what a row is and were not taken.

`retrospective.scored_not_reported` carries the counts. It is null unless the
head's scores came from a file of scores. Otherwise it names the head and the
calibration whose threshold decides "flagged", and gives one entry per period
(`all`, and `after_reader_cutoff` when the head names a reader):

- `scored`: PRs in the file of scores;
- `reported`: scored PRs that have a row in this report;
- `not_reported`: the rest, counted by reason;
- `not_reported_flagged`: of those, the PRs whose score is at or above the
  threshold.

| Reason                  | The scored PR has no row because                                  |
| ----------------------- | ----------------------------------------------------------------- |
| `shared_landing_commit` | it landed in a commit whose row is another PR                     |
| `outside_report_window` | it merged outside the report's window                             |
| `not_in_report`         | its landing commit has no row in the report, for any other reason |

A PR's period comes from the merge time its score was built for. `scored`
always equals `reported` plus the `not_reported` counts, so no scored PR is
left out of both. These PRs are in no result: the precision, recall and flag
rate are over reported rows only. A reader should show the `not_reported`
counts next to any result they could have changed.

The PRs themselves are not in the payload, so these counts cannot be recomputed
from the rows. The validator checks that they add up.

## Every number is recomputed from the rows

`deriveRetrospectiveCounts` is the single definition of a result's counts.
The validator uses it, and the scanner will use it in step 4. Validation
recomputes every result from the per-PR rows and rejects any count, reason
tally, denominator or shown value that differs. The rules:

- **Agent segment:** PRs with `agent_at_merge: agent` only. Unknown attribution
  is in neither the agent segment nor counted as human.
- **Unknown outcomes:** immature or missing outcomes are never negatives. They
  count toward the flag rate but not toward precision or recall.
- **Zero denominators:** a cell with a zero denominator can't be shown.

The scanner still owns floors and suppression, as in v1. The validator checks
that payloads are consistent; it doesn't check policy.

## Honesty invariants (new in v2)

| Code                                       | Fails when                                                                                                                                                                           |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `retrospective_status_mismatch`            | The retrospective is available without heads, calibrations or results, or is unavailable without a reason, or is unavailable with results                                            |
| `reference_unknown`, `reference_duplicate` | A calibration, result or prediction points at a missing reference, or a reference is reused                                                                                          |
| `result_key_duplicate`                     | Two results share a (target, horizon, calibration, segment) key                                                                                                                      |
| `target_mismatch`                          | A result's target or horizon differs from its head's. A head is never scored against a target it wasn't trained for                                                                  |
| `split_membership_conflict`                | The split is leave-repo-out, but the repo is in the training data                                                                                                                    |
| `training_cutoffs_out_of_order`            | Training rows post-date their labels, or the labels post-date `trained_at` (the same rule applies to a calibration fit)                                                              |
| `prediction_before_split`                  | Under a time split, an evaluated PR merged on or before `labels_observed_by`, so the model saw labels from after it merged                                                           |
| `calibration_rows_overlap`                 | An evaluated PR is among the rows the repo calibration was fitted on                                                                                                                 |
| `calibration_state_inconsistent`           | Available without a version or threshold, unavailable without a reason, or an unavailable calibration is used                                                                        |
| `local_calibration_below_minimum`          | A repo calibration is available with N undefined, or with fewer fit rows than N                                                                                                      |
| `prediction_state_inconsistent`            | A score or flag is present on an unscored row, a reason is missing, or a reason is from the wrong list                                                                               |
| `prediction_coverage_mismatch`             | A PR doesn't have exactly one prediction per available calibration                                                                                                                   |
| `flag_threshold_mismatch`                  | `flagged` doesn't equal score ≥ threshold                                                                                                                                            |
| `target_label_inconsistent`                | A PR is missing the target a result uses, or `positive` is set on an immature or missing outcome                                                                                     |
| `result_counts_not_reproducible`           | Counts or reason tallies differ from the rows                                                                                                                                        |
| `result_metric_mismatch`                   | A cell's n or shown value differs from the rows                                                                                                                                      |
| `zero_denominator_shown`                   | A cell is shown with no denominator                                                                                                                                                  |
| `reader_cutoff_missing`                    | A result is for PRs merged after a reader's cutoff, but its head names no reader                                                                                                     |
| `reader_period_missing`                    | A head names a reader, but a result is not also given for PRs merged after its cutoff                                                                                                |
| `scored_not_reported_inconsistent`         | `scored` is not `reported` plus the `not_reported` counts, a flagged count exceeds its reason's count, a period is missing or exceeds `all`, or `reported` exceeds the report's rows |

The v1 invariants (`suppressed_cell_has_value`, `section_status_mismatch`,
`prediction_without_provenance`, `horizon_not_declared` and the rest) still
apply, and also cover the new cells. Every new object is closed, so the same
forbidden-key tests as v1 (source, path, author, SHA and the rest) reject leaks
inside heads, calibrations, results, predictions and targets.

## Fixtures

| Fixture         | Shows                                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retrospective` | Leave-repo-out on a repo outside the training data. Both segments shown; repo calibration unavailable                                               |
| `time-split`    | A repo in the training data. PRs before the split are excluded; the agent segment is suppressed below the positive floor                            |
| `reader-split`  | A head with a reader. Every result is given for all PRs and for PRs merged after the reader's cutoff. Also counts three scored PRs that have no row |
| `suppressed`    | A 12-PR repo. Both results suppressed for `reworked_below_floor`; descriptive coverage still shown                                                  |
| `unavailable`   | No artifact: `unavailable: no_artifact`, with no predictions                                                                                        |

All are `data_origin: fixture`, with synthetic scores, outcomes and artifact
identity. Fixture suppression copies the proposed scanner rule: a cell needs
n ≥ `min_cell_n`, and a result needs positives ≥
`min_reworked_for_retrospective`. Each new invariant also has an invalid
fixture.

## Decisions that need agreement

These are proposals, not adopted decisions. Record each one in the Program
Decision Log once it's adopted.

1. **Flag-rate denominator:** scored PRs, including those with unknown
   outcomes. The site needs a separate, explicitly defined field if it wants a
   rate over all PRs.
2. **Time-split rule:** evaluated merges must come after the training labels
   were read (`labels_observed_by`), not just after the last training merge.
   This is stricter than a date split on features alone.
3. **Targets:** results use corrective-rework definitions only, and must match
   the head's declared target. HOK-2825 fixes the head's target and input
   contract. The fixtures' `fixture-features` contract is a placeholder.
4. **Floors:** v2 reuses v1's floors for each cell and for the result's
   positives. `min_local_calibration_labels` waits on HOK-2824.
5. **Size limits:** at most 4 heads, 8 calibrations, 64 results, and 16
   predictions per PR.
6. **Reader cutoff:** "after" means a later UTC day than the cutoff date. A PR
   merged on the cutoff day is not after it.
7. **`trained_at` for a deterministic fit:** `rework-risk/0.2.0` is refitted
   byte-identically from its dataset, so its `trained_at` is when the training
   dataset was assembled.
8. **One row per landing commit (decided, HOK-3596):** PRs that share a
   landing commit are not given rows of their own. Every scored PR without a
   row is counted in `retrospective.scored_not_reported` under a named reason.
9. **Rollout:** the site and store vendor `fixtures/arbiter/report-v2/` and
   validate with the core validator. Only then does the scanner emit v2 (step
   6). v1 output stays available for consumers that only use the descriptive
   report.
