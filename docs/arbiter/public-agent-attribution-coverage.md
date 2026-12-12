# Public agent attribution coverage

Protocol 1.0.0. Window 2026-02-02 through 2026-08-01 (exclusive). Eligible merged PRs have a 30-day outcome in the pinned 18-repo cohort. Percentages use all eligible PRs in the row as the denominator.

| Repository            | Eligible | claude-code    | codex       | github-copilot | devin     | cursor-background-agent | jules     | Unknown agent   |
| --------------------- | -------- | -------------- | ----------- | -------------- | --------- | ----------------------- | --------- | --------------- |
| All repos             | 117991   | 13887 (11.77%) | 514 (0.44%) | 887 (0.75%)    | 1 (0.00%) | 127 (0.11%)             | 1 (0.00%) | 102574 (86.93%) |
| apache/airflow        | 4484     | 138 (3.08%)    | 21 (0.47%)  | 1 (0.02%)      | 1 (0.02%) | 0 (0.00%)               | 0 (0.00%) | 4323 (96.41%)   |
| ClickHouse/ClickHouse | 6911     | 3615 (52.31%)  | 61 (0.88%)  | 2 (0.03%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 3233 (46.78%)   |
| cockroachdb/cockroach | 2214     | 236 (10.66%)   | 0 (0.00%)   | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 1978 (89.34%)   |
| discourse/discourse   | 3834     | 43 (1.12%)     | 5 (0.13%)   | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 3786 (98.75%)   |
| django/django         | 431      | 0 (0.00%)      | 2 (0.46%)   | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 429 (99.54%)    |
| dotnet/runtime        | 3616     | 7 (0.19%)      | 0 (0.00%)   | 721 (19.94%)   | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 2888 (79.87%)   |
| elastic/kibana        | 10901    | 1069 (9.81%)   | 5 (0.05%)   | 154 (1.41%)    | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 9673 (88.73%)   |
| getsentry/sentry      | 9998     | 2586 (25.87%)  | 46 (0.46%)  | 0 (0.00%)      | 0 (0.00%) | 10 (0.10%)              | 0 (0.00%) | 7356 (73.57%)   |
| grafana/grafana       | 6423     | 792 (12.33%)   | 12 (0.19%)  | 0 (0.00%)      | 0 (0.00%) | 25 (0.39%)              | 0 (0.00%) | 5594 (87.09%)   |
| home-assistant/core   | 8290     | 863 (10.41%)   | 18 (0.22%)  | 6 (0.07%)      | 0 (0.00%) | 0 (0.00%)               | 1 (0.01%) | 7402 (89.29%)   |
| kubernetes/kubernetes | 1781     | 2 (0.11%)      | 2 (0.11%)   | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 1777 (99.78%)   |
| llvm/llvm-project     | 22623    | 526 (2.33%)    | 100 (0.44%) | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 21997 (97.23%)  |
| mattermost/mattermost | 1112     | 159 (14.30%)   | 0 (0.00%)   | 0 (0.00%)      | 0 (0.00%) | 87 (7.82%)              | 0 (0.00%) | 866 (77.88%)    |
| PostHog/posthog       | 19402    | 3303 (17.02%)  | 65 (0.34%)  | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 16034 (82.64%)  |
| python/cpython        | 2490     | 301 (12.09%)   | 7 (0.28%)   | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 2182 (87.63%)   |
| pytorch/pytorch       | 7503     | 95 (1.27%)     | 97 (1.29%)  | 3 (0.04%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 7308 (97.40%)   |
| rust-lang/rust        | 3788     | 0 (0.00%)      | 1 (0.03%)   | 0 (0.00%)      | 0 (0.00%) | 0 (0.00%)               | 0 (0.00%) | 3787 (99.97%)   |
| vercel/next.js        | 2190     | 152 (6.94%)    | 72 (3.29%)  | 0 (0.00%)      | 0 (0.00%) | 5 (0.23%)               | 0 (0.00%) | 1961 (89.54%)   |

| Agent                   | Marked PRs | Explicit model | Audit sample available |
| ----------------------- | ---------: | -------------: | ---------------------: |
| claude-code             |      13887 | 10509 (75.68%) |                100/100 |
| codex                   |        514 |      4 (0.78%) |                100/100 |
| github-copilot          |        887 |      0 (0.00%) |                100/100 |
| devin                   |          1 |      0 (0.00%) |                  1/100 |
| cursor-background-agent |        127 |      0 (0.00%) |                100/100 |
| jules                   |          1 |      0 (0.00%) |                  1/100 |

Unknown agent includes 39 conflicting and 126 inherited-upstream PRs. Unknown provenance does not establish human authorship. Explicit model coverage uses marked PRs for that agent as the denominator.

These are observable signal counts. Independent human precision results are pending.
