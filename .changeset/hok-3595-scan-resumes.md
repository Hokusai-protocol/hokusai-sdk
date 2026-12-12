---
"@hokusai/scan": patch
---

A `report` scan with a state directory records each PR it finishes as it goes. A scan that is interrupted and run again with the same command skips the PRs it finished. The progress is kept apart from the finished checkpoint, so an interrupted scan is never read as a finished one. `report-scored` no longer stops a long report scan at 6 hours: the limit grows with the window, at 30 seconds per PR.
