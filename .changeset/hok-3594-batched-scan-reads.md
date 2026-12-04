---
"@hokusai/scan": patch
---

`hokusai-scan report` reads GitHub in batches. It asked five questions per PR, one request each: the PR, its commits, its cross-references, its evidence history and its CI. One GraphQL query now answers each question for a batch of PRs. Anything a batch cannot answer in full is asked per PR as before, so a scan reports the same PRs. The scan also stops requesting check runs it never used, and with `--static-analysis off` (the default) it reads diff statistics from the repository's objects instead of checking out every PR.

The per-PR cross-reference lookup reads every page of a PR's timeline, up to the first 100 cross-references. It read only the first page, so a PR with 100 or more timeline events lost its later cross-references and could be labelled as having no follow-up.
