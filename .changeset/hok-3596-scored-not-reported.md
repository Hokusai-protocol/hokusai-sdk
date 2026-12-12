---
"@hokusai/core": minor
"@hokusai/scan": minor
---

`arbiter_report/v2` (proposed) gains `retrospective.scored_not_reported`. A report has one row per commit that landed on the default branch, and a file of scores has one row per PR, so PRs that landed together were dropped from the report without a trace. The new field counts every scored PR that has no row, by reason (`shared_landing_commit`, `outside_report_window`, `not_in_report`), for all PRs and for PRs merged after the reader's cutoff, with the flagged ones counted apart. It is null unless the scores came from a file of scores. The validator rejects counts that do not add up (`scored_not_reported_inconsistent`). A report scan pinned to a scores file fills it in.
