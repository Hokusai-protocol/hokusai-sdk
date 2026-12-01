---
'@hokusai/core': minor
'@hokusai/scan': patch
---

The proposed `arbiter_report/v2` changes for a head that reads PR text through a language model (HOK-3552). Heads gain `reader` (the model that reads each PR, and its knowledge cutoff) and `training.dataset_sha256`; `training.dataset_version` and `training.split_manifest_sha256` may be null. Every result gains `period` (`all` or `after_reader_cutoff`) and a `base_rate` cell. `deriveRetrospectiveCounts` takes the reader cutoff and reads `merged_at`. New invariants `reader_cutoff_missing` and `reader_period_missing`, a `reader-split` fixture, and exports `RETROSPECTIVE_PERIODS` and `mergedAfterReaderCutoff`. v2 is still a proposal and no consumer has accepted it; `arbiter_report/v1` is unchanged.

`@hokusai/scan`: `buildRetrospective` emits the new fields. A head with a reader gets every result for all PRs and for PRs merged after the reader's cutoff.
