# Public corpus candidate roster

[HOK-3627](https://linear.app/hokusai/issue/HOK-3627/build-a-targeted-candidate-list-for-underrepresented-coding-agents) expands discovery before [HOK-3612](https://linear.app/hokusai/issue/HOK-3612/select-and-scan-200-agent-heavy-public-repos-for-the-agent-dataset) freezes the scan cohort.

The roster uses merged PRs from April 1 through July 31, 2026, with October 1, 2026 as the maturity cutoff. This extends the pilot window backward and includes all five published-report repositories at the 500-merge floor. The shorter May–July window had 418 merges for tldraw. The four-month window has 588.

## Selection

GitHub repository search supplies public, active candidates across 18 primary languages. Additional searches seed candidates with known bot accounts and detector-supported body markers for GitHub Copilot, Devin, Cursor Background Agent and Jules. A repository qualifies with at least 500 GitHub-indexed PR merges into its default branch during the window. Corpus enumeration will check first-parent landing and final eligibility.

The five published reports have reserved slots. The ordinary-traffic lane fills 63 of 250 slots by default-branch merge volume, rotating through primary languages and repository size bands. The signal lane prioritizes the strongest verified repositories for the four pilot gaps, then ranks the remaining candidates by confirmed PR count. Selection also limits concentration by language and size when the measured pool allows it.

The roster records confirmed PRs and contributing repositories for each agent. Counts are lower bounds from bounded searches and an additional traffic sample. The detector checks bot identities, head branches, landing trailers and bodies that GitHub shows as unedited since merge. Search hits require detector confirmation. Discovery omits full PR commit and edit history. A gap is the difference between the confirmed count and 1,000, so it measures how much coverage remains unconfirmed. The final corpus will supply the exact denominator, primary-row eligibility and outcomes.

## December 8, 2026 snapshot

Discovery checked 4,791 public leads and qualified 366. The published candidate roster contains 250 unique repositories, including 182 selected for agent signals, 63 for ordinary traffic, and five published-report anchors. It spans 22 primary languages and all three GitHub repository storage size bands. [Candidate roster](../../fixtures/arbiter/corpus/hok-3627-candidate-roster.json)

| Agent | Confirmed PRs | Contributing repos | Gap to 1,000 |
| --- | ---: | ---: | ---: |
| Claude Code | 7,696 | 216 | 0 |
| Codex | 418 | 62 | 582 |
| GitHub Copilot coding agent | 1,225 | 74 | 0 |
| Devin | 1,246 | 27 | 0 |
| Cursor Background Agent | 1,127 | 45 | 0 |
| Jules | 539 | 8 | 461 |

The completed discovery and targeted follow-up runs used 895 GitHub GraphQL requests and zero model calls. A rerun using the checkpoints reproduced the roster byte for byte with zero GitHub requests. The 250 candidates are the input to cohort selection.

## Reproduce discovery

```sh
pnpm --filter @hokusai/core build
pnpm --filter @hokusai/scan build
node scripts/corpus/discover-candidate-roster.mjs \
  --from 2026-04-01 --until 2026-08-01 \
  --cache "$candidate_cache" --out "$candidate_roster"
```

Pass `--stage inventory` to stop after repository and volume checks. Rerun with the same cache to reuse completed queries. Use a new cache to refresh the GitHub snapshot. Checkpoints retain repository metadata and detector classifications. The report contains repository-level counts. Both stages use GitHub metadata and run without repository clones or model inference. The search uses GitHub's documented app-author qualifiers. [GitHub search documentation](https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests)
