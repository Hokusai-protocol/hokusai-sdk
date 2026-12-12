---
'@hokusai/scan': patch
---

`report-scored` asks the scorer for the report's window to the second, not the whole UTC days collected around it (HOK-3598). The scorer no longer pays for PRs merged in the hours before the window starts, which the report left out. The scores file, the planned PR count and the report now cover the same PRs, apart from PRs counted under a named reason. New export: `scoredReportWindow`.
