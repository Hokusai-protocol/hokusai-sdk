---
'@hokusai/scan': minor
'@hokusai/core': patch
---

Wire the retrospective into the report scan, off by default (HOK-2826 step 6a). `hokusai-scan report --report-v2` emits the proposed `arbiter_report/v2`; without the flag the output is `arbiter_report/v1`, byte-identical to before. The `--retrospective-artifact`, `--retrospective-split-manifest`, `--retrospective-artifact-sha256`, `--retrospective-target` and `--retrospective-horizon` options pin a head artifact. A pinned artifact that fails a check stops the scan instead of producing a report. Only synthetic fixture artifacts can be scored until HOK-2825 ships a head.

When an artifact is pinned, `runReportScan` reads the repository's stable ID from `getRepo` (`ScanRepository.databaseId`), runs the existing corrective-rework detector over the scan window, and hands the retrospective to `options.retrospective.onResult`. Its return value stays the v1 draft. The scan-state config hash covers the artifact digest and the feature, target and split versions, so changing any of them invalidates the checkpoint. New exports: `emitReportV2`, `retrospectiveStateConfig`, `RetrospectiveUnavailableError`, `s2BaseFromLabel`. `buildRetrospective` now takes S2 labels as projections (`RetrospectiveS2Base`), which is what the scan keeps.

`@hokusai/core`: `validateArbiterReportV2` no longer depends on object key order when it recomputes a result's counts, so a report re-read from sorted-key JSON validates. The `arbiter_report/v2` contract is unchanged.
