---
'@hokusai/scan': minor
'@hokusai/core': patch
---

Add portable retrospective metrics and suppression (HOK-2826 step 4). `buildRetrospective` joins the scorer's predictions to corrective-rework labels on PR number and merge SHA, and produces `arbiter_report/v2` results for all PRs and for agent-attributed PRs. Labels come from the existing corrective-rework deriver and its S2 linkage, for the definition the head declares; an immature or missing outcome is never a negative. Every count comes from `deriveRetrospectiveCounts`, and intervals from `wilsonInterval`. Suppression applies v1's floors to each result and each cell independently. `composeReportV2` combines the result with a v1 report for validation. No scanner emits v2 yet; emission stays `arbiter_report/v1`.

`@hokusai/core` exports `RetrospectiveCountRow`, the three per-PR fields `deriveRetrospectiveCounts` reads; a full `PrRowV2` still qualifies. The `arbiter_report/v2` contract is unchanged.
