---
'@hokusai/scan': minor
---

The report scan no longer drops a PR that was closed without merging but whose change landed on the default branch (HOK-3597). GitHub gives such a PR no merge time, and the scan read that as "could not find PR". It now dates the PR by its landing commit, as the corpus does, so a report covers the same PRs as its scores file. `ScanPullRequest.mergedAt` is now `string | null`.

`report-scored` keeps each step's whole stderr in `<out>/logs/<step>.log`, so a PR the scan skipped can be traced afterwards. `ScoredReportDeps.runCli` and `runScorer` take an optional log path, and `scoredReportPaths` returns `logs`.
