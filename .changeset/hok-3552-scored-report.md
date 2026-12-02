---
'@hokusai/scan': minor
---

One command from a repository to a scored report (HOK-3552). `hokusai-scan report-scored <owner/name>` collects a repository that is in no corpus, scores it with `rework-risk/0.2.0` through the data pipeline's scorer, and writes the proposed `arbiter_report/v2`. It is resumable, refuses a private repository without a consent record, refuses training and held-out repositories, bounds the window to 365 days and 2,000 PRs before anything is collected, and keeps PR text in a local directory outside git. See `docs/arbiter/scored-report.md`.

- `example-batch` scores each repo when `--model`, `--pipeline-dir` and `--cap-usd` are given, pins both scans to the scores, and records model spend and wall time per report. Its `score` step is no longer a fixed `unavailable`.
- `corpus-backfill` fetches a clone's blobs without labelling. `corpus-features --ci-capture-from <iso>` replaces the fixed CI capture date for runs outside the corpus; the corpus default is unchanged. `oneRepoManifest` builds a manifest for one repository and window.
- New exports: `runScoredReport` and its helpers (`chooseLookback`, `checkConsentRecord`, `scoredReportScanArgs`, `scoredReportPaths`, `ScoredReportRefusal`).

The report scan takes `--min-age-days`: the window ends that many days before the clock. `report-scored` defaults it to 30 so every PR in the report can have a 30-day outcome.
