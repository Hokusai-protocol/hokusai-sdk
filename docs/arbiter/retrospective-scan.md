# Retrospective in the report scan (HOK-2826 step 6a)

**Status: off by default.** `hokusai-scan report` emits `arbiter_report/v1`
exactly as before unless `--report-v2` is given. A pinned head artifact can
only be a synthetic `data_origin: fixture` one, because no head runs inside
the scanner (HOK-2825). Real scores come from a pinned scores file instead
(HOK-3552, [scored-report.md](scored-report.md)). The site (HOK-2828) and the
store (HOK-3217) have not accepted v2, so nothing should consume this output
yet.

- Scan wiring: `runReportScan` in `packages/scan/src/orchestrate/scan-report.ts`
- Detection: `packages/scan/src/orchestrate/corrective-labels.ts`
- Emitter: `emitReportV2` in `packages/scan/src/report/build.ts`
- Scorer and results: [retrospective-scorer.md](retrospective-scorer.md),
  [retrospective-results.md](retrospective-results.md)

## Options

| Option                                  | Meaning                                                                      |
| --------------------------------------- | ---------------------------------------------------------------------------- |
| `--report-v2`                           | Emit the proposed `arbiter_report/v2` instead of v1                          |
| `--retrospective-artifact <path>`       | The head artifact                                                            |
| `--retrospective-split-manifest <path>` | The split manifest the artifact names by hash                                |
| `--retrospective-artifact-sha256 <hex>` | The digest the artifact's bytes must have                                    |
| `--retrospective-target <cr-x.y.z>`     | The corrective-rework definition the artifact must declare                   |
| `--retrospective-horizon <days>`        | The horizon the artifact must declare: 14, 30 or 60, and one of `--horizons` |

The five `--retrospective-*` options pin one artifact. They are given
together or not at all, and they need `--report-v2`.

A scores file is pinned instead with `--retrospective-scores <path>`,
`--retrospective-scores-sha256 <hex>`, `--retrospective-target` and
`--retrospective-horizon`, plus at least one of `--exclude-corpus-manifest
<path>` (repeatable) and `--exclude-hashes <file>`. The two kinds of pin can't
be combined. [scored-report.md](scored-report.md) lists its checks; steps 2 to
5 below are the same for both. `--contribute` sends v1
and can't be combined with `--report-v2`.

```sh
hokusai-scan report owner/name --report-v2 \
  --retrospective-artifact head.json \
  --retrospective-split-manifest split.json \
  --retrospective-artifact-sha256 <64 hex> \
  --retrospective-target cr-0.2.0 \
  --retrospective-horizon 30
```

## What each combination does

| Options                  | Output                                                                           |
| ------------------------ | -------------------------------------------------------------------------------- |
| None                     | `arbiter_report/v1`, byte-identical to the output before these options existed   |
| `--report-v2`            | v2 with the v1 descriptive report and `retrospective: unavailable (no_artifact)` |
| `--report-v2` and a pin  | v2 with heads, calibrations, per-PR targets and predictions, and results         |
| A pin that fails a check | No report. The command exits 2 and names the failed checks                       |

A pinned artifact that can't be used stops the scan. It never falls back to a
report that looks successful. The checks are the scorer's, and they run before
any scan work.

A fixture artifact marks the whole v2 report `data_origin: fixture`. The
descriptive numbers in it are real, but the report can't be published as real
data.

## What the scan does when an artifact is pinned

1. **Repository ID.** `getRepo` returns GitHub's stable repository ID. The
   scorer uses it for training membership, so a renamed or transferred repo is
   still recognised. Offline there is no ID, and the scan fails with
   `repo_identity_missing`.
2. **Evidence.** Merge-time evidence is collected for every report PR, as
   before.
3. **Corrective detection.** The existing detector (`correctiveCorpusRepo`)
   runs over the scan's window. Report PRs are the originals; every other PR
   and every revert commit in the window is a possible fix. SZZ blame runs only
   when the head's target admits the `szz` proxy.
4. **Labels.** Each PR's outcome is derived by the existing deriver from its
   S2 label and the accepted repair pairs.
5. **Scoring and results.** The scorer scores the cohort; step 4 builds the
   results and applies suppression.

A PR has no outcome, and is never read as "not reworked", when detection
didn't cover it: there is no GraphQL access, the PR wasn't enumerated, an
accepted fix couldn't be measured, or a blame failed.

## Checkpointing

Scores, outcomes, repair pairs and results are recomputed on every scan from
the pinned inputs. None of them is written to the checkpoint. The checkpoint
holds what it held before: derived features, attribution and S2 label
projections.

When an artifact is pinned, the scan-state config hash also covers:

- the artifact digest;
- the feature contract;
- the target and horizon;
- the split, the split manifest hash, and the dataset version and hash;
- the corrective labeller version;
- the scores file's digest, when one is pinned.

Changing any of them, or adding or dropping the pin, invalidates the
checkpoint and forces a full rescan.

An incremental scan and a full scan with the same pinned inputs, including
the clock, give byte-identical v2 output.

One difference predates this step and applies to v1 as well. A label cached
as mature is not recomputed, so it keeps the `label_hash` from the scan that
computed it, and that hash covers `computed_at`. An incremental scan run at a
later clock than its checkpoint can therefore differ from a full scan in
`label_hash` and in nothing else. The retrospective is identical.

## Not here

- Repo calibration (step 5, waits on HOK-2824).
- Making v2 the default, and the consumer fixtures for the site and store
  (the rest of step 6).
- A head that runs inside the scanner (HOK-2825). `rework-risk/0.2.0` is
  scored outside it: [scored-report.md](scored-report.md).
