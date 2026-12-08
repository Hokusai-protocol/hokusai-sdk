# Public coding-agent attribution

Protocol 1.0.0, [HOK-3611](https://linear.app/hokusai/issue/HOK-3611/raise-agent-and-model-attribution-on-public-prs-and-report-coverage).

An attributed pull request (PR) contains visible evidence that the named agent helped produce the merged change. The detector returns a single agent or unknown, an explicitly recorded model or unknown, signal types, and an evidence confidence category. Unmarked PRs have unknown provenance. Coverage is the share of eligible merged PRs that the protocol can attribute under its rules.

## Rules by agent

| Agent                       | Recognized bot or app login        | Other identity signals                                                                                                                                 |
| --------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code                 | `claude`, `claude-code`            | `claude/` and `claude-code/` branches, Anthropic Claude co-author or commit identity, explicit Claude Code generation line, Claude Code session footer |
| Codex                       | `codex`, `chatgpt-codex-connector` | `codex/` branches, Codex co-author or commit identity, explicit Codex generation line, Codex task footer                                               |
| GitHub Copilot coding agent | `copilot`, `copilot-swe-agent`     | `copilot/` branches, coding-agent app co-author or commit identity, explicit GitHub Copilot coding-agent or cloud-agent generation line                |
| Devin                       | `devin-ai-integration`             | `devin/` branches, Devin app co-author or commit identity, explicit Devin generation line, Devin session footer                                        |
| Cursor Background Agent     | `cursor`, `cursoragent`            | Explicit Cursor Background Agent or Cloud Agent generation line, Cursor agent session footer                                                           |
| Jules                       | `google-labs-jules`                | Numeric `jules-<session-id>` branches, Jules app co-author or commit identity, explicit Jules generation line                                          |

Bot rules require a GitHub Bot author type or `[bot]` login. Commit identity rules use exact service email patterns or known linked bot accounts. Named `Assisted-by`, `Generated-by`, and `Co-developed-by` declarations count in the trailing commit metadata block. For squashed PRs, the recorded landing commit can preserve those declarations or co-author trailers. Repo-specific labels require an explicit owner mapping. The pinned cohort replay uses no named label mappings.

Generation footers must be standalone. Quoted text, code fences, HTML comments, generic bots, and bare product labels supply no named evidence. A generic Copilot co-author can come from IDE or CLI use. A generic Cursor branch can come from other Cursor workflows. The protocol leaves those cases unnamed unless separate evidence identifies the coding agent.

Exact bot and service commit identities and matched-head coder routes are classified as high confidence. Branches, owner labels, generation lines, and session footers are medium confidence. These categories describe the evidence type. Human review estimates precision separately. Conflicting agent identities and recognizable upstream imports are unknown. A recorded model is kept only when explicit eligible sources agree. Model sources include structured model trailers, explicit model identifiers on named disclosures, recognized model-bearing co-author identities, and coder-route metadata bound to the PR head. The protocol records the supplied model label without inferring the model from the agent or vendor.

Examples and reference material are available in the [Jules GitHub App](https://github.com/apps/google-labs-jules), [Cursor Cloud Agents documentation](https://cursor.com/docs/release-notes/cloud-agents), and [Codex co-author examples](https://github.com/openai/codex/discussions/2807).

## Coverage and limits

Use the [pinned cohort coverage table](public-agent-attribution-coverage.md) to see marked counts and denominators by agent and repository. The broader HOK-2822 union also counts unnamed agents and different evidence types. Report named coverage and broader observable-agent coverage with their respective definitions.

- Unmarked IDE assistance, removed trailers, squashes without preserved metadata, incomplete public history, and unsupported agents can all leave work unattributed.
- Agents disclose evidence differently. The observed share depends on repo conventions, tool workflow, time period, and whether the agent uses a dedicated account. Coverage cannot estimate actual agent use or recall.
- More than one tool can help with a PR. Mixed signals can leave the agent or model unknown, and recognizable imports can carry markers for work authored elsewhere.
- A recorded model label can be an alias or a human-entered claim. A PR may contain multiple commits and multiple routing decisions. These counts describe observable disclosures.

## Run the cohort replay

From the SDK root, with the preserved HOK-2822 corpus cache:

```bash
pnpm --filter @hokusai/core build
pnpm --filter @hokusai/scan build
node scripts/corpus/public-agent-attribution.mjs \
  --cache-dir ~/hokusai-data/arbiter-corpus \
  --out-dir /tmp/public-agent-results \
  --private-dir /tmp/public-agent-review
```

The replay verifies the pinned S2 and feature rows and their PR identities. It uses the 30-day outcome only to select the same eligible cohort and then uses evidence at merge. It writes a per-PR attribution JSONL, a coverage table, and aggregate JSON. The audit directory must be outside a Git worktree because it holds raw review evidence and the answer key.

## Independent precision audit

Select up to 100 predicted positives per agent from the pinned cohort by ascending hash of the versioned seed, repo, and PR number. The reviewer receives the historical evidence and a blank sheet. Keep the prediction key separate and shuffle rows across agents. For each item the reviewer records the agent, evidence scope, reviewer name, and short evidence rationale. Use `direct`, `inherited`, `ambiguous`, or `no_evidence` for scope. The agent is one of the IDs in the table, `other`, or null.

The audit packet adds 99 public Devin bot-account PRs and 99 public Jules
bot-account PRs to the one cohort case for each agent. The supplemental sampling
frame uses merged PRs opened by the corresponding GitHub App on five days in the
same window (February 3, March 5, April 7, May 12, and June 9, 2026).
Search results are bounded to the first 100 per day per app in creation order.
The selection excludes cohort repos, keeps at most one candidate per external repo
using the seed `hok-3611-bot-account-topup-v1` and PR URL, and verifies merged
public status and the bot-account signal. Score the external cases separately
to measure agreement on those selected app-authored cases. The cohort
positive-only sample measures precision among marked PRs. Measuring recall
requires a sample of unmarked PRs as well. A direct attribution to the predicted
agent counts as confirmed. A different agent, inherited work, ambiguity, or no
evidence counts as unconfirmed.

```bash
node scripts/corpus/public-agent-attribution-review.mjs \
  --key /tmp/public-agent-review/review-key.jsonl \
  --labels /path/to/returned-labels.jsonl
```
