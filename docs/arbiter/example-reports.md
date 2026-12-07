# Rework Risk example reports

Status: selection, the batch command, scoring and the automated checks are built. The first scored batch (`first-5`, as of 2026-12-01T23:00Z, window ending 30 days back) ran on 2026-12-05 for $0.99 of new model spend: every scan and re-scan is byte-identical, and each report matches `hokusai-scan report-scored`'s byte for byte (HOK-3599). The first batch has two reports that clear the overall outcome floor, deno and zed. uv (19), n8n (7) and codex (0) are below the 20-outcome floor. The batch needs three additional qualifying reports before launch (HOK-3515).

The launch needs public example reports at `hokus.ai/r/{org}/{repo}`. This is
the pipeline that makes them. Every step runs from a manifest and a command,
so the first 5 reports go through the same path as the next 500.

| Step         | What                                                    | Status                                                                |
| ------------ | ------------------------------------------------------- | --------------------------------------------------------------------- |
| 1. Select    | Manifest plus probe; eligible or not, with reasons      | Built                                                                 |
| 2. Generate  | One batch command: score, scan, re-scan, render, review | Built; save the hosted private render for the review step |
| 3. Review    | Automated honesty checks, then human sign-off           | v1 and v2 checks, followed by human sign-off                                                |
| 4. Publish   | Batch visibility flip, opt-out, refresh                 | Owner-approved visibility change through the hosted site              |
| 5. Unit cost | Compute, wall time, review minutes per report           | Wall time per step and model spend per report recorded                |

## 1. Selection

- **Manifest:** `fixtures/arbiter/example-reports/manifest.json`. It lists
  candidates with a batch and a role (`primary`, `swap`, `dry_run`), and the
  thresholds. It is separate from the corpus manifests, so corpus and example
  repos never mix. Every change goes in `changes`.
- **Probe:** `node scripts/example-reports/probe.mjs [--as-of <iso>]`. It
  writes `fixtures/arbiter/example-reports/probe.json` and prints a table.
  The GitHub measurements are the cohort probe's own code
  (`scripts/corpus/lib/github-probe.mjs`), including agent attribution
  through `attributePullRequest`. The rule is `decideExample` in
  `@hokusai/scan`. The output records every failed check, not only the first.
- **Window:** the `window_days` before `as_of − horizon_days`, so the counts
  cover PRs whose 30-day outcome is already known.

### Thresholds (selection 0.2.0)

| Check                                 | Bar                                   | Why                                                                                                            |
| ------------------------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Merged PRs per year                   | ≥ 300                                 | Enough PRs for report cells (n floor 20)                                                                       |
| PRs based on the default branch       | ≥ 50%                                 | The labels follow the default branch                                                                           |
| Default-branch commits mapped to a PR | ≥ 80%                                 | The enumerator maps PRs from commits                                                                           |
| PRs whose landing commit names them   | ≥ 25%                                 | The scanner finds a PR only by the number in its landing commit's subject; rebase merges carry none            |
| Revert PRs per year                   | ≥ 20                                  | Lower bound on reworked PRs; must be ≥ the report's retrospective floor (`min_reworked_for_retrospective`, 20) |
| Agent-authored share of sampled PRs   | ≥ 2%                                  | The report's agent segment needs some agent PRs                                                                |
| Merge convention                      | squash, merge commit, rebase or mixed | What the enumerator supports                                                                                   |
| Archived                              | no                                    |                                                                                                                |

The landing-commit screen was added after the dry run. zephyrproject-rtos/zephyr
passed the probe, with every commit mapped to a PR on GitHub, but it
rebase-merges, so no landing commit names its PR and the scan found 0 PRs.
The share is measured on the probe's PR sample. Squash repos ranged from 54% to
89% and still scanned the full 500 PRs, so the floor is set only to catch
near-zero visibility.

The revert count is a screen, not the decision. Reworked PRs under cr-0.2.0
also include explicit repairs, so a repo can clear the retrospective floor
with fewer reverts. The scan's own suppression is what decides whether a
report shows the retrospective.

### Training and holdout exclusion

A model must never be shown on a repo it trained or was evaluated on. Every
such repo is in a corpus manifest: the development repos, and the HOK-3028
evaluation slice, which is drawn from the cohort's own repos. So:

- The probe excludes any candidate found in a manifest under
  `exclude_corpus_manifests`, in any status, including alternates and
  swapped-out repos.
- The reason is always `in_training_or_holdout`. It is the same for
  development and slice repos, and the evaluation-slice manifest is never
  read, so the output does not reveal which repos are held out.
- A renamed repo is resolved to its current name first, and exclusion is
  checked under both names.
- A private set that is not in a public manifest can be passed with
  `--exclude-hashes <file>`: `{ "salt": "<hex>", "sha256": [...] }`, each
  entry `hashRepo(salt, "owner/name")`. Only the file's SHA-256 is recorded.

Known-answer audit items for HOK-3269 come from repos outside the cohort.
They were labelled by people, not trained on, so those repos stay eligible.

## 2. Generation

```
node packages/scan/dist/cli.js example-batch \
  --manifest fixtures/arbiter/example-reports/manifest.json \
  --probe fixtures/arbiter/example-reports/probe.json \
  --batch first-5 --out <dir outside the repo> [--roles primary,swap] [--repo owner/name] [--force] \
  [--model <fitted model> --pipeline-dir <hokusai-data-pipeline> --cap-usd <dollars per repo> \
   [--cap-usd-for owner/name=<dollars>]... [--lookback-days 365] [--min-age-days 30] [--max-prs 2000]]
```

- Runs only repos the probe marked eligible, and never a corpus repo, even
  if the probe file says otherwise. Primaries by default.
- For each repo: scoring, a `report` scan, a second scan at the same `as_of`,
  rendering, then review. Outputs go to `<out>/<owner>__<name>/`.
- Scoring runs when `--model`, `--pipeline-dir` and `--cap-usd` are given
  (together or not at all). It is the `report-scored` path
  ([scored-report.md](scored-report.md)) up to its scores file, under
  `<out>/<owner>__<name>/scored/`. Both scans are then pinned to that file and
  emit `arbiter_report/v2`. The cap is per repo; `--cap-usd-for owner/name=N`
  sets one repo's cap, because readings cost $0.013 to $0.029 a PR across
  repos. A repo whose scoring stops at the cap is `partial`, is not scanned,
  and resumes on the next run. Without the options the step records
  `unavailable` and the scans emit v1.
- A scored scan is `report-scored`'s report step: the same window, ending
  `--min-age-days` (default 30) before the clock, and the same time limit,
  which grows with the window. The scan and the re-scan each keep a checkpoint
  in `<repo dir>/scan-state/` and `rescan-state/`, so an interrupted scan
  resumes and the re-scan never reuses the scan's work. Each keeps its whole
  stderr in `<repo dir>/logs/`. New scores make both scans stale, even when
  they cost the same.
- Unit cost: `batch-state.json` records, per repo, the `score` step's model
  spend (`cost_usd`) and `totals` with wall time and spend.
- Resumable and safe to re-run. `<out>/batch-state.json` records each
  step's status, exit code and wall time. A finished step is skipped unless
  `--force`. One output directory holds one batch at one `as_of`.
- Rate limits: before each scan it reads `gh api rate_limit` and waits for
  the reset when fewer than 500 calls remain.
- Versions: `<out>/run.json` records the scanner, labeller and normalization
  versions, the report policy, and the manifest and probe hashes. The payload
  carries the scanner version from `SCAN_VERSION`, which `pnpm sync:versions`
  keeps equal to the package version. With scoring it also records the model
  version, the model file's hash, the label definition and the scoring cap
  and window.
- Stage the scored payload privately through the hosted report store, then
  save the authenticated preview HTML as `<repo dir>/report.html`. The batch
  uses it on its next run. The standalone reviewer accepts the same HTML via
  `--page`. Keep reports and previews outside git.

## 3. Review

`example-review --report <json> --repo <owner/name> --manifest <example manifest> [--rescan <json>] [--page <html>] [--consent <json>] [--exclude-hashes <json>]`
exits 1 when any check fails. The batch runs the same checks on every report.
The checks re-derive what they can instead of trusting the payload.

| Check                      | Fails when                                                                                                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `schema_valid`             | The payload breaks its v1 or v2 schema or invariants                                            |
| `real_data`                | `data_origin` is not `scan`, or the repo is a fixture                                                      |
| `repo_matches_candidate`   | The payload is for a different repo                                                                        |
| `prs_found`                | The scan found fewer PRs than the cell floor (20), e.g. a rebase-merging repo                              |
| `not_training_repo`        | The repo is held out or a training repo lacks a valid v2 time split                                    |
| `retrospective_present`    | The predictive section is missing or suppressed                                                            |
| `out_of_sample_provenance` | No model provenance; or, under a time split, a scored PR merged on or before the split date                |
| `threshold_consistent`     | A PR's flag does not follow its score and the threshold, or `flagged_share` does not match the flagged PRs |
| `policy_is_default`        | The report's floors differ from the default policy                                                         |
| `suppression_consistent`   | Re-applying suppression changes anything: a cell below its floor was shown                                 |
| `rescan_reproduces`        | No re-scan, or the re-scan differs anywhere but `scanned_at`                                               |
| `threshold_shown`          | The rendered page does not print the threshold                                                             |
| `copy_vocabulary`          | The page breaks the positioning rules below                                                                |
| `reader_shown`              | The v2 page omits the model version or frontier reader |
| `reader_cutoff_shown`       | The v2 page omits the reader cutoff or its separate result or insufficient-outcomes state |
| `repository_consent`       | GitHub visibility is unverified or a private repo lacks a matching consent record |
| `versions_recorded`        | A version is missing or differs from the one the batch pinned                                              |

Copy rules, from the positioning guidance:

- The model predicts. Copy never says it judges, grades, evaluates or reviews.
- No "Arbiter", and no raw label names (survival, followup, substantially
  rewritten).
- No defect claims ("corrective", "defective", "caused by a bug"). The claim
  is "reverted or repaired". The one exception is the approved annotation
  "possible defect revert", for reverts made within 48 hours. Reports generated
  before the rule was confirmed carry it with "(lower confidence)".
- Never a gate: no blocking merges, no auto-merge.
- Say that outcomes informed probability calibration. Claims that a benchmark gate passed or that outcome training improved the ranking fail review.
- No illustrative content: "illustrative", "placeholder", "sample data",
  fixture names.

**Borderline** means the report passes but a person must read it. The
triggers are:

- fewer than 1.5× the retrospective floor of reworked PRs;
- a shown retrospective cell with n under twice the cell floor;
- agent attribution coverage within 0.1 of its floor;
- a judgement word anywhere on the page.

At the first batch every report gets human review. At scale, a sample does,
plus every borderline report.


## 4. Preview, sign off, and publish

1. For each eligible repo, stage `report.json` with the pipeline report store
   (`PUT /api/v1/arbiter/reports`) while its site visibility is `PRIVATE`.
   As an authorized reviewer, run the dry plan with `--capture-previews --site`
   and `HOKUSAI_REPORT_SESSION_COOKIE` to save the hosted pages as
   `report.html` beside `report.json` and `rescan.json`. Use the same site
   origin and reviewer identity for publication.
2. Run the dry plan. It re-runs review from the artifacts and returns hashes
   for reports that pass. Use the same example manifest and, if applicable,
   the same private `--exclude-hashes` inventory as the batch.
3. After the launch owner approves an individual report and rendered page,
   record its returned `repo`, `report_sha256`, and `page_sha256` with the
   owner's `approved_by` in a local JSON array. Keep approvals and the opt-out
   file outside the repo. Any replacement report or edited page requires a
   fresh sign-off.
4. After the owner authorizes publication, rerun the plan with `--apply`,
   `--site`, and `--approvals`. Supply the authenticated owner or admin Cookie
   header through `HOKUSAI_REPORT_SESSION_COOKIE` and the corresponding
   `__csrf` token from the site's `GET /api/auth/csrf` through
   `HOKUSAI_REPORT_CSRF_TOKEN`. The command compares the staged payload and
   page to the approved artifacts before calling the site's visibility route.
   The result lists each repo's outcome, so successful flips are visible even
   if another repo fails. Re-running the flip is safe.

```sh
hokusai-scan example-publish \
  --manifest fixtures/arbiter/example-reports/manifest.json \
  --out "$batch_dir" --opt-outs "$opt_outs"
```

### Maintainer opt-out

Use the Rework Risk contact flow to request removal. The operator records the
GitHub `owner/name` in the persistent opt-out JSON array, then runs the same
command with `--withdraw-only --apply --site` and the site credentials. This
sets the site report to `PRIVATE` even if its original review or approval is
unavailable. Keep the repo on the opt-out list for future batches. Start with
an empty array when there are no requests.

### Refresh

Run the dry command with `--refresh-plan` on a regular schedule against the
last published batch. It lists repos whose scan clock is at least one outcome
horizon old (30 days for the launch manifest), excluding opt-outs. For each
listed repo, run `example-batch --repo owner/name --as-of <new clock>` in a new
batch directory with the same manifest, scoring options, and caps. This adds
a newly mature window without overwriting the previous batch. Preview the
refreshed report in staging or withdraw the live report before replacing its
payload at the same site URL. Re-run review and get fresh sign-off for the
replacement before publishing. The refresh plan itself is read-only.
