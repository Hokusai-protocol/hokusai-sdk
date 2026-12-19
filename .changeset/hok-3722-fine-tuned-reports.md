---
'@hokusai/scan': minor
---

`report-scored` scores with the fine-tuned Rework Risk model when `--model` is its manifest (`.json`): it reads `rework_risk_scores/1.2.0` (no reader, the model's own threshold), checks the model's training list before collecting anything, requires the HOK-3627 roster as an exclusion, records the model version, base model, cost per PR and disclosure version, and never mixes models in one `--out`. Private repositories are scored only with the fine-tuned model. `example-review` passes a report with no frontier reader.
