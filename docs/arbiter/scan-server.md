# Rework Risk scan server

The scan server works through a queue of public repositories without stopping ([HOK-3725](https://linear.app/hokusai/issue/HOK-3725)). For each one it collects merged PRs, their merge-time text and diffs, and the `cr-0.2.0` outcomes. It uses the same pinned steps as the [corpus pilot](corpus-pilot.md).

## What it does, in order

1. It takes the next new repository and counts its merged PRs. Under 500, it rejects the repository and deletes the data.
2. It scans the first window: April to July 2026, with outcomes read at October 1.
3. When no new repository waits, it adds later months to the repositories already scanned. Each month is scanned 61 days after it ends, when its 60-day outcomes have closed.
4. When fewer than 20 repositories wait, it searches GitHub for more, at most once a week.

A scan that fails is tried three times, an hour or more apart, and then skipped. After a restart, scans continue from their checkpoints. The queue takes no new scans when less than 40 GB of disk is free.

## Repositories people ask for on the site

When a scan slot is free, the server first asks the site for a public repository somebody requested ([HOK-3738](https://linear.app/hokusai/issue/HOK-3738)). Only then does it go on with the corpus queue. A scan that is already running is not interrupted. The code is `scripts/corpus/site_requests.py`.

1. It claims one repository from the site and renews the claim every 5 minutes. A claim that is not renewed for 30 minutes goes back in the queue.
2. It checks the limits: public, at most 10 GB, and at least 300 merged PRs in the report's window. The window is the year that ended 30 days ago, up to 2,000 PRs.
3. It puts the repository on the training or held-out side with the same hash as any other. The repository also joins the end of the corpus queue. Forks and archived repositories get a report but do not join.
4. It runs `report-scored` with the model the live Check serves. If the repository is in the training or held-out data, or scoring stops at its cap, it builds the report without scores.
5. It puts the report in the staging bucket under `reports/requests/`. An AWS Lambda function publishes it. The server holds no site or report-store credential.
6. It tells the site the request is complete, which the site accepts only once the report is public. If it fails, it sends a reason that the site shows.

**Spend.** A report's readings cost at most $6. A day's cost at most $50, counted in UTC on the day each repository was claimed. The $6 is set aside before a claim. When the day has no room left, requests wait in the site's queue until the next day, and the log says `requests_daily_limit`. `requests/spend.json` has the amounts.

**After a restart** the server goes on with the claims it had. After a request ends, its text is deleted. Its readings are kept, so asking again does not pay for them twice.

Requests are on only when `/etc/rework-scan.env` has every name in `REQUIRED` in `site_requests.py`. hokusai-infrastructure writes that file. The log says `requests_off` when a secret is missing, and the server tries again every 10 minutes.

**The GitHub token must be a classic token with no scopes.** GitHub leaves PR mentions out, with no error, for some fine-grained tokens. Fixes found through an issue are then missed, and rework rates read too low ([HOK-3751](https://linear.app/hokusai/issue/HOK-3751)). Before the server claims or resumes a request, it checks a public PR that has mentions. If it sees none, the log says `requests_token_cannot_see_mentions`. If GitHub does not answer, it says `requests_token_unchecked`. Either way requests wait in the site's queue, and the server checks again every 10 minutes. The service reads the token only when it starts, so restart it after changing the token.

## Training and held-out repositories

Each repository is put on one side when it enters the queue, before it is scanned. The choice is a hash of its GitHub id and a secret in `queue.json`, so a rename does not change it. One in four is held out.

`queue.json` and the scan folders name held-out repositories. Keep them on the server. Logs, metrics and the daily report hold counts only. To assemble training data, read only the list that `export --role training` writes.

## When GitHub's evidence changes

Some fixes are found through links between issues and PRs. When a repository turns its issues off, GitHub drops those links, and a later scan finds fewer reworked PRs. On December 17, 2026, a fresh scan of one repository lost 2 of its 10 reworked PRs this way. The queue records `issues_enabled` when a repository enters, and `export` includes it, so training can leave these repositories out.

## Set up the queue

Run these on the server as the `scan` user, with the service stopped. `scan-queue.py` is in `scripts/corpus/`.

```sh
python3 scan-queue.py --root /data/scan init
python3 scan-queue.py --root /data/scan import --role training --repos training.json --corpus /data/imported/corpus
python3 scan-queue.py --root /data/scan import --role held_out --repos held-out.json --corpus /data/imported/corpus
python3 scan-queue.py --root /data/scan import --role excluded --repos excluded.json
python3 scan-queue.py --root /data/scan add roster.json
```

Import earlier repositories before adding a roster, so the queue cannot take one twice or change its side. Each import file is a JSON list of names. `add` and `import` call GitHub, so run them through `server/with-token.sh`.

`init --config <json>` overrides the settings listed in `DEFAULTS` in `scan-queue.py`.

## Check on it

```sh
systemctl status rework-scan
journalctl -u rework-scan --since today
python3 scan-queue.py --root /data/scan report
```

The report is also emailed every day. An alarm is raised when no scan has finished in 24 hours, or when the server stops reporting. Very large repositories can take 10 hours, but the others keep finishing.

## Change the version

The server installs one SDK commit and one hokusai-data-pipeline commit (the report scorer), set by `rework_scan_sdk_commit` and `rework_scan_scorer_commit` in hokusai-infrastructure. Changing it replaces the server and keeps the data disk. Finished scans are kept. Unfinished ones start again, so one scan never mixes two versions.
