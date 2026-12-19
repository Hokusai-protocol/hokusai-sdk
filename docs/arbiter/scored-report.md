# One command from a repository to a scored report (HOK-3552)

**Status: built, and run end to end with paid scoring on six public
repositories (2026-12-03); a seventh report was built from HOK-3549's
readings. None is published.** The report it writes is the proposed
`arbiter_report/v2`, which the site (HOK-2828) and the store (HOK-3217) have
not accepted, so nothing should consume the output yet.

- Command: `hokusai-scan report-scored`
- Code: `packages/scan/src/scored-report/` (`run.ts`, `cli.ts`)
- Scores loader: `packages/scan/src/retrospective/precomputed.ts`
- Scorer: `scripts/arbiter/rework_risk.py score` in hokusai-data-pipeline
  (HOK-3549, `docs/arbiter/rework-risk-scoring.md` there)
- Contract: [report-contract-v2.md](report-contract-v2.md)

## Which model (HOK-3722)

Reports score with the fine-tuned model the live Check serves, so a repo's report and its
Check come from the same model. Pass its manifest as `--model` (a `.json` file, e.g.
`~/.hokusai-private/hok-3719/rework-risk-0.3.0.json`) and a `--pipeline-dir` whose Python has
`tinker` and `tml_renderers` (`--python ~/.venvs/hok-3555/bin/python`). A fitted
`rework-risk-0.2.0.joblib` still works for public repos, as a rollback.

|                      | Fine-tuned (`rework-risk/0.3.0`)                                                                                                                                                     | 0.2.0 (rollback)                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Scorer               | Tinker: three seeds, averaged log-odds, same prompt and code as the live Check                                                                                                       | Frontier reader plus fitted features |
| Threshold            | 0.0416 (HOK-3659), from the manifest                                                                                                                                                 | 0.0508                               |
| Reader in the report | None (`heads[].reader: null`, no after-cutoff period)                                                                                                                                | Named, with its knowledge cutoff     |
| Scores file          | `rework_risk_scores/1.2.0`                                                                                                                                                           | `rework_risk_scores/1.1.0`           |
| Cost                 | List price, about $0.0026 a PR, reserved exactly                                                                                                                                     | Batch, about $0.016 a PR             |
| Private repos        | With a consent record under the current disclosure                                                                                                                                   | Refused                              |
| Training check       | The manifest's own list (`rework_risk.py overlap`), before anything is collected, plus `--exclude-corpus-manifest fixtures/arbiter/corpus/hok-3627-candidate-roster.json` (required) | The corpus manifests                 |

**Training overlap.** The fine-tuned model trained on 187 repos (188 with validation), all
chosen from the HOK-3627 roster or the HOK-3022 cohort. Its held-out repos came from the
roster too. So a fine-tuned run needs the roster as an exclusion list, and refuses every repo
in it with the same reason as a training repo: the output never says which a repo is. The
plan step also asks the pipeline whether the manifest's hashed training list holds the repo.
That check prints a count and names only repos that pass, so it never lists a training repo.

**One report, one model.** The state file records the model version, its base model, the cost
per PR, the pricing and, for a private repo, the disclosure version. An `--out` scored with one
model file is refused for another: 0.2.0 and fine-tuned scores never mix.

**Base model.** The fine-tuned model is built on `thinkingmachines/Inkling-2-Mini`, released on
2026-11-20 with no published training cutoff. The scores file records both. Every PR in a
report window ending 30 days back predates that release, so pretraining may have seen some of
them: leave-repo-out rules out the model's own training, not its base model's.

## Why a separate command

`rework-risk/0.2.0` reads each PR's title, description and diff through a
language model. The report scan discards PR text by design and cannot run that
model. So the text is collected into a local corpus directory, the data
pipeline's scorer reads it and writes a scores file, and the report scan takes
that file in place of a head artifact.

## Running it

```sh
hokusai-scan report-scored owner/name \
  --out <dir outside any git work tree> \
  --model <rework-risk-0.2.0.joblib> \
  --pipeline-dir <hokusai-data-pipeline checkout> \
  --cap-usd 40 \
  --exclude-corpus-manifest fixtures/arbiter/corpus/hok-3022-cohort.json
```

| Option                               | Meaning                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `--out`                              | Everything the run writes. Must be outside any git work tree                          |
| `--model`, `--pipeline-dir`          | The fine-tuned manifest (`.json`) or a fitted 0.2.0 file, and the scorer's checkout   |
| `--cap-usd`                          | The most the report's readings may cost, over every run. Required                     |
| `--exclude-corpus-manifest` (repeat) | Corpus manifests: every repo the model trained on or is held out for. At least one of |
| `--exclude-hashes`                   | this and `--exclude-hashes` (a salted hash list, as the example probe takes)          |
| `--consent`                          | The owner's consent record. Required for a private repository                         |
| `--as-of`                            | The report's clock. Default: now                                                      |
| `--lookback-days`, `--max-prs`       | The window. Defaults: 365 days, 2,000 PRs                                             |
| `--min-age-days`                     | The window ends this many days before `--as-of`. Default: 30, the outcome horizon     |
| `--python`                           | The interpreter for the scorer. Default: the checkout's `venv`, else `python3`        |
| `--force`                            | Re-run finished steps. Paid readings still come from the scorer's cache               |
| `--no-report`                        | Stop after scoring                                                                    |

Exit codes: 0 the report is written; 2 bad input or a refusal; 3 a step
failed; 4 scoring stopped at the cap. After 3, run the same command again to
resume. After 4, run it again with a higher `--cap-usd`.

**The cap is for the report, not for one pass.** It bounds what the window's
readings cost over every run into the same `--out`. The scorer reserves more
per reading ($0.0375) than a reading costs (about $0.016), so one pass stops
early. The command runs the scorer again with what is left of the cap until
the readings are done or the remainder cannot reserve one more. Readings
already in the cache are counted before any are bought.

## Steps

| Step                        | Runs                                                 | Writes under `<out>`                        |
| --------------------------- | ---------------------------------------------------- | ------------------------------------------- |
| `plan`                      | Visibility, consent, training check, window          | `manifest.json` (a one-repo manifest)       |
| `enumerate`                 | `corpus-enumerate`                                   | `corpus/<owner>__<name>/` clone and PR list |
| `backfill`                  | `corpus-backfill`: every blob, so diffs read locally | the clone                                   |
| `ci`, `evidence`,`timeline` | `corpus-features --step …`                           | `feature-evidence/`                         |
| `extract`                   | `corpus-features --step extract`                     | `features.jsonl.gz`                         |
| `score`                     | `rework_risk.py score`                               | `scores.json`, `score-cache/`               |
| `report`                    | `report --report-v2 --retrospective-scores …`        | `report.json`                               |

`<out>/scored-report-state.json` records each step's status, exit code and
wall time, the plan, what scoring cost, and totals. A finished step whose
output exists is skipped. A different repository, clock or window in the same
`--out` is refused.

**Each step keeps its whole output.** `<out>/logs/<step>.log` holds the step's
stderr, with every run appended under a dated line. The state file keeps only
the last lines of a failed step. A PR the report scan skipped
(`warn: GitHub could not find PR #N; skipped`) can be traced in
`logs/report.log`.

**A PR closed without merging is reported.** Some PRs land in a commit a
maintainer made by hand, or a merge bot closes them rather than merges them.
GitHub records no merge time for these. When a commit on the default branch
names such a PR, the report dates it by that commit, as the corpus does. Only a
PR GitHub does not have at all is skipped.

**An interrupted report scan resumes.** The scan records each PR it finishes
in `<out>/scan-state/progress.jsonl` as it goes. Run the same command again
and it skips those PRs. The progress file is separate from the scan's finished
checkpoint and is removed when the scan finishes, so an interrupted scan is
never read as a finished one. It holds only what the checkpoint holds: merge
keys and derived report fields, no PR text. Two things are not saved and are
done again on a resume: the clone, and the merge-time evidence, which is raw
PR history and is kept in memory only.

Every step has a 6-hour limit. The report scan's limit grows with its window:
30 seconds per PR when that is more than 6 hours (16 hours 40 minutes for
2,000 PRs).

**Outcome labels are not a step.** The report scan derives them itself with
the corrective-rework detection it already runs for any pinned head
([retrospective-scan.md](retrospective-scan.md)). The scorer needs no labels.

**The window.** The report covers PRs merged from `--lookback-days` before
`--as-of` to `--min-age-days` before it. The default end is 30 days back, so
every PR in the report is old enough to have a 30-day outcome. With an end at
the clock, a busy repository's 2,000 most recent PRs can all be too new to
have one. If GitHub counts more than `--max-prs` merged PRs in the window, its
start is moved later until they fit, so collection and model spend are bounded
before they start. Outcomes are still observed up to `--as-of`. The choice is stored and reused on every later run. Text is
collected in whole UTC days around the window. CI is captured from the
window's first day (`--ci-capture-from`), not from the corpus's fixed date.

**The scorer reads the report's window, to the second.** Its `--from` and
`--until` are the window's ends (`scoredReportWindow`), not the whole days
collected around it, so it pays for no PR the report leaves out. The scan
includes its window's last second and the scorer stops before `--until`, so
`--until` is one second past the end. Before this, a clock at 23:00 UTC left
up to 23 hours of PRs scored and paid for but outside the report: 6 to 72 PRs
per repository in the first batch. A scores file written before this change
still counts those PRs under `outside_report_window`.

## What the report scan checks

`--retrospective-scores` pins a scores file by SHA-256, with the target and
horizon it must be for. Any failed check stops the scan with exit 2 and no
report. The checks are in `SCORER_LOAD_CHECKS`:

| Check                                       | Fails when                                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `digest_mismatch`                           | The bytes don't hash to the pin. Nothing is read before this passes                                 |
| `artifact_malformed`, `runtime_unsupported` | Not a `rework_risk_scores/1.1.0` file, or a row is invalid or repeated                              |
| `scores_incomplete`                         | The scorer stopped at its cap and readings are still missing                                        |
| `scores_repo_mismatch`                      | The file is for another repository                                                                  |
| `feature_contract_mismatch`                 | The scores were built on another feature manifest                                                   |
| `target_mismatch`, `horizon_mismatch`       | The model's target or horizon differs from the pin                                                  |
| `training_provenance_invalid`               | A training cutoff or the reader is missing, cutoffs are out of order, or labels were read too early |
| `threshold_provenance_invalid`              | No stored threshold                                                                                 |
| `scores_flag_mismatch`                      | A row's flag does not equal score ≥ the stored threshold                                            |
| `split_unsupported`                         | The file does not claim leave-repo-out                                                              |
| `repo_in_training_or_holdout`               | The repo is in a corpus manifest. One reason for training and held-out repos                        |
| `membership_unverifiable`                   | No exclusion list was supplied                                                                      |
| `scores_after_merge`                        | A row's `as_of` is later than its PR's merge time                                                   |

Per PR: no row for the PR's landing commit, or a row the reader never
answered for, is `not_scored: missing_merge_time_inputs`. It is never scored
from features alone.

**Membership has two layers.** The scorer refuses its own training repos from
a list inside the model file. The scan checks the corpus manifests, which
also cover the held-out slice. The slice file itself is never read, and both
cases give the same reason.

**Leaks.** A feature cannot use what happened after the merge: the corpus
extractor replays state at the merge, and `features.test.ts` and
`feature-replay.test.ts` fail when a post-merge event changes a column. A
score cannot either: each row carries the time its features were built for,
and a time after the merge stops the scan.

## What the payload carries

- The model: `heads[].head_id` and `head_version` (`rework-risk`, `0.2.0`),
  and `artifact_sha256`, the hash of the fitted model file.
- The reader: `heads[].reader.model` and `knowledge_cutoff`.
- Results for all PRs and, separately, for PRs merged after the reader's
  cutoff (`period: after_reader_cutoff`). PRs merged on or before it may have
  been in the reader's own training data.
- For each result: precision, recall, flag rate and base rate, with counts.
  That is enough to say "1 in N flagged PRs was later reverted or repaired,
  against 1 in M overall".
- The fixed threshold: the top 10% of scores on training data, stored with
  the model.

Repo calibration stays `unavailable: local_calibration_undefined` (HOK-2824).

## Private repositories

Scoring sends PR text to a model provider. For a private repository the run
stops in `plan`, before anything is collected, unless the model is the
fine-tuned one and `--consent` names a record for that repository with `who`,
`repo`, `when` and `disclosure_version` (HOK-3550 owns collecting it). The
record is needed on every run and is passed to the scorer, which also checks
that its disclosure version is the current one (it names Tinker). 0.2.0 never
scores a private repository: it sends PR text to a provider the disclosure
does not name, and `example-review` fails such a report.

## Where raw text lives

Titles, bodies and diffs exist only under `<out>/corpus/` and
`<out>/score-cache/`. `--out` inside a git work tree is refused. The scores
file and the report hold numbers and hashes. Nothing is uploaded.

## Known gaps

- **PRs that share a landing commit.** The report scan has one row per commit
  that landed on the default branch. The scorer has one row per PR. When
  several PRs land in one commit, the report has a row for one of them. The
  others are counted in `retrospective.scored_not_reported` by reason
  (HOK-3596), and are in no result. In the first real report 49 of 2,000
  scored PRs had no row for this reason, 27 of them flagged, and 47 merged
  after the reader's cutoff: there the report's results cover 18 flagged PRs
  and the scores file has 45.
- **The report step is the slow one.** It reads GitHub in batches (HOK-3594).
  On the first real repository that took it from 3 hours 43 minutes to about
  40 minutes for 1,683 PRs. About half of what remains is the survival label,
  which reads each PR's later history from the local clone; the rest is
  GitHub queries and the clone itself.
- **A wider window needs a new directory.** The scan's checkpoint only extends
  forward in time. The command refuses a changed window in the same `--out`
  for this reason.
- **Small after-cutoff samples.** A rate is shown only with at least 20
  reverted or repaired PRs. One repository's months since the reader's cutoff
  rarely have that many, so the after-cutoff rates are usually suppressed and
  only the counts are given.

## Not here

- Review of v2 payloads and publishing (HOK-3553).
- The page (HOK-2828).
- Repo calibration (HOK-2824).
- The within-repo top 10%. The scores file carries each PR's rank; the report
  uses the fixed threshold only.
