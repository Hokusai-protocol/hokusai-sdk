---
'@hokusai/scan': minor
---

`corpus-repo-report` names the coding agent as the open dataset does (HOK-3686). `attribution.harness.id` now comes from public agent attribution 1.0.0, the same measurement that sets `agent_at_merge`, so it covers Claude Code, Codex, GitHub Copilot, Devin, Jules and Cursor, and is null unless `agent_at_merge` is `agent`. A named PR also counts as an identified agent PR. Harness coverage and the harness survival table follow from the new names. The live scanner's attribution is unchanged.
