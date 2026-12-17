# Rework Risk scan server

The scan server works through a queue of public repositories without stopping ([HOK-3725](https://linear.app/hokusai/issue/HOK-3725)). For each one it collects merged PRs, their merge-time text and diffs, and the `cr-0.2.0` outcomes. It uses the same pinned steps as the [corpus pilot](corpus-pilot.md).

## What it does, in order

1. It takes the next new repository and counts its merged PRs. Under 500, it rejects the repository and deletes the data.
2. It scans the first window: April to July 2026, with outcomes read at October 1.
3. When no new repository waits, it adds later months to the repositories already scanned. Each month is scanned 61 days after it ends, when its 60-day outcomes have closed.
4. When fewer than 20 repositories wait, it searches GitHub for more, at most once a week.

A scan that fails is tried three times, an hour or more apart, and then skipped. After a restart, scans continue from their checkpoints. The queue takes no new scans when less than 40 GB of disk is free.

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

The server installs one SDK commit, set by `rework_scan_sdk_commit` in hokusai-infrastructure. Changing it replaces the server and keeps the data disk. Finished scans are kept. Unfinished ones start again, so one scan never mixes two versions.
