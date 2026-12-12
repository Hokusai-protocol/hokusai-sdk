---
'@hokusai/scan': minor
---

Add `hokusai-scan corpus-repo-report` (HOK-3656). It builds a descriptive `arbiter_report/v2` for each repo from a finished corpus run, with the retrospective unavailable. It uses the scanner's own attribution engine, candidate-feature extractor, S2 label projection and emitter, and takes `agent_at_merge` from the corpus's merge-time feature columns under the scanner's rule. It makes no GitHub or model calls: the local clone is read with lazy fetching disabled.
