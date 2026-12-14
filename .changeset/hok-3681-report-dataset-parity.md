---
'@hokusai/core': minor
'@hokusai/scan': minor
---

Align corpus repo reports with the open dataset (HOK-3681). `arbiter_report/v2` PR rows gain optional `author_is_bot` and `dependency_bot`, and the schema now describes `agent_at_merge`. `corpus-repo-report` and the dataset export (`scripts/corpus/measure-pilot.mjs`) now share one measurement, `measureCorpusRepo`. `agent_at_merge` comes from public agent attribution 1.0.0 instead of the training marker: `agent` only when an agent is named and the author is not a dependency bot, and `unknown` for conflicting or inherited signals. Each PR also carries cr-0.2.0 targets read from the stored corrective labels: resolved is `mature`, unresolved is `missing`. Reports now require `corrective.cr-0.2.0.jsonl.gz`, and a corpus with duplicate PRs is refused.
