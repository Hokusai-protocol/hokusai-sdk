# Retrospective metrics and suppression (HOK-2826 step 4)

**Status: in use, v2 off by default.** The report scan calls this for a pinned
fixture artifact and for a pinned scores file
([retrospective-scan.md](retrospective-scan.md),
[scored-report.md](scored-report.md)). Emission stays `arbiter_report/v1`
unless `--report-v2` is given. The tests here use synthetic artifacts and
made-up outcomes.

Since HOK-3552 each result also has a `base_rate` cell (positives over
evaluable PRs, with the cell floor only) and a `period`. A head that names a
reader gets every result twice: for all PRs, and for PRs merged after the
reader's knowledge cutoff. Each is suppressed on its own counts.

- Code: `packages/scan/src/retrospective/results.ts`
- Exports: `buildRetrospective`, `composeReportV2`,
  `deriveRetrospectiveTarget` in `@hokusai/scan`
- Input: the scorer's output ([retrospective-scorer.md](retrospective-scorer.md))
- Output: the `retrospective` block and per-PR `targets` and `predictions` of
  `arbiter_report/v2` ([report-contract-v2.md](report-contract-v2.md))

## Labels

`deriveRetrospectiveTarget` produces one `targets[]` entry per PR, for the
head's target and horizon. It adds no definition of rework:

- The outcome comes from `deriveCorrectiveRowsFromBases`, the existing
  corrective-rework deriver, with `definition_version` set to the head's target. The proxies
  that count are the ones `CORRECTIVE_REWORK_DEFINITIONS` lists for it.
- The S2 link is the deriver's own: the corrective row is derived from the
  PR's S2 survival label and its accepted repair pairs.

Only the definition version, the horizon, the status and the boolean are
projected. No URL, SHA, repair-pair id or reason code leaves the function.

| Status     | When                                                                                                                                              | `positive`       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `mature`   | The S2 label is present, and repairs were looked for through the whole horizon (`merged_at + horizon_days <= as_of`)                              | `true` / `false` |
| `immature` | S2 says the horizon hasn't been reached, or repairs weren't looked for through all of it                                                          | `null`           |
| `missing`  | No S2 row for this PR, landing and horizon; an S2 row missing for another reason; two rows computed at once; or a repair filed on another landing | `null`           |

An immature or missing outcome is never a negative. It counts toward the flag
rate when the PR was scored, and toward nothing else.

## Join

Predictions, labels and agent attribution join on PR number and merge SHA, the
key the scorer uses. The join is exact in both directions: every cohort PR
must have been scored and nothing else may have been. A mismatch throws
instead of producing a partial result.

## Counts and intervals

Every count comes from `deriveRetrospectiveCounts`, the function the v2
validator recomputes with. There is one result per available calibration and
per segment (`all`, `agent_attributed`). Intervals are `wilsonInterval` at
95%.

## Suppression

Each result is judged on its own counts, so the two segments are suppressed
independently. The rules are v1's:

| Rule                                                                 | Applies to           | Reason                 |
| -------------------------------------------------------------------- | -------------------- | ---------------------- |
| The cell's denominator is below `min_cell_n`                         | Each cell            | `n_below_floor`        |
| The cell's denominator is below `min_reworked_for_retrospective`     | Precision and recall | `reworked_below_floor` |
| The result has fewer than `min_reworked_for_retrospective` positives | Every cell           | `reworked_below_floor` |
| The denominator is zero                                              | Each cell            | `n_below_floor`        |

A result is `suppressed` when every cell is, and its reasons are the union of
its cells'. A suppressed cell has no value and no interval. Counts stay in the
result for audit.

A zero is shown only when it was measured over a real denominator, such as 0
of 25 repaired PRs flagged. With no flags, precision is 0 of 0 and is
suppressed.

## Missing provenance

The retrospective is `unavailable`, with typed reasons, no results, no
predictions and no targets, when:

- the scorer returned `unavailable` (its reasons are carried through);
- the head has no artifact digest, split manifest hash or cutoffs, or a
  calibration has no threshold or belongs to another head
  (`provenance_invalid`);
- the artifact's `data_origin` differs from the report's
  (`artifact_unverified`);
- the head's horizon isn't one the report declares (`target_not_supported`).

Eligibility then carries `no_model_provenance`.

## Eligibility

`eligibility.retrospective` is true only when at least one result is shown.
Otherwise `eligibility.reasons` gains the results' suppression reasons.
`composeReportV2` carries the descriptive report over unchanged, so a sparse
repo keeps its coverage and aggregates while its results are suppressed.

## Not here

- Repo calibration is step 5 and waits on HOK-2824.
- Wiring into `runReportScan` and the CLI is in
  [retrospective-scan.md](retrospective-scan.md).
