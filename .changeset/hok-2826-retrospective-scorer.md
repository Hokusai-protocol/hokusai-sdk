---
'@hokusai/scan': minor
'@hokusai/core': patch
---

Add the local retrospective scorer adapter (HOK-2826 step 3). `loadRetrospectiveScorer` verifies a head artifact's digest, feature contract, preprocessing, target, horizon, score direction and training provenance, and decides from the split manifest whether this repo is leave-repo-out or time-split. Membership is keyed on GitHub's stable repository ID, so a renamed or transferred training repo is still recognised, and training and threshold-fit labels must have had the full horizon to mature. `scoreRetrospective` then scores PRs from merge-time evidence at the artifact's fixed threshold, with no network and deterministic output. Any failed check returns `unavailable` with typed reasons and no scores. Only synthetic fixture artifacts can be scored until HOK-2825 ships a head; no scanner emits predictions yet.

`@hokusai/core` exports `isFlaggedAtThreshold` and `mergedAtOrBeforeCutoff`, the per-prediction rules `validateArbiterReportV2` already applied, so the scorer shares them. `@hokusai/scan` also exports `hashRepoId` and `isRepoDatabaseId`; `hashRepo` and `repoKey` now live in a shared `repo-identity` module and are exported as before. The `arbiter_report/v2` contract is unchanged.
