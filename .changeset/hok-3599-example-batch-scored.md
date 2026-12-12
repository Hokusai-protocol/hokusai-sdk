---
'@hokusai/scan': minor
---

`example-batch` with scoring now runs like `report-scored` (HOK-3599). The window ends `--min-age-days` (default 30) before the clock. Each scan keeps a checkpoint (`scan-state/`, `rescan-state/`) so an interrupted scan resumes, and its whole stderr (`logs/`). The scan's time limit grows with the window instead of a fixed 4 hours. `--cap-usd-for owner/name=dollars` sets one repo's cap. New scores make the scans stale even when they cost the same. `ScoredInputs` gains `minAgeDays`, `BatchDeps.runScan` takes the scan's files, and `appendStepLog` is shared with `report-scored`.
