#!/usr/bin/env python3
"""Scan public repositories one after another, without stopping (HOK-3725).

The queue takes the next repository, checks it has enough merged PRs, and runs
run-pilot.py on it in its own work directory. When no new repository waits, it
adds later months to the repositories already scanned. When the queue runs low,
it looks for new candidates.

Repositories people ask for on the site come before all of these (site_requests.py, HOK-3738).

A repository is put in training or held out when it enters, by a secret hash.
It never changes sides. The state file names held-out repositories, so logs and
reports carry counts only.
"""

import argparse
import fcntl
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from site_requests import Requests

HERE = Path(__file__).resolve().parent
SDK = HERE.parents[1]
REPO = re.compile(r"[\w.-]+/[\w.-]+")
TRAINING, HELD_OUT, EXCLUDED = "training", "held_out", "excluded"
QUEUED, RUNNING, DONE, REJECTED, FAILED = "queued", "running", "done", "rejected", "failed"
DEFAULTS = {
    # The first window and its cutoff are HOK-3612's, so new and old repositories compare.
    "window": {"merged_from": "2026-04-01", "merged_until": "2026-08-01", "as_of": "2026-10-01"},
    "cutoff_days": 61,  # later months wait this long, which closes the 60-day outcomes
    "held_out_share": 0.25,
    "min_prs": 500,
    "jobs": 3,
    "heap_mb": 12288,
    "repo_timeout_hours": 24,
    "max_attempts": 3,
    "retry_after_minutes": 60,
    "min_free_gb": 40,
    "refill_below": 20,
    "refill_every_days": 7,
    "roster_size": 250,
    "discovery_pages": 10,
}


def now():
    return datetime.now(timezone.utc)


def stamp(value=None):
    return (value or now()).isoformat(timespec="seconds")


def read(path):
    return json.loads(Path(path).read_bytes())


def write(path, value):
    pending = path.with_suffix(".partial")
    with pending.open("w") as f:
        f.write(json.dumps(value, indent=1, sort_keys=True) + "\n")
        f.flush()
        os.fsync(f.fileno())
    pending.replace(path)


def log(event, **facts):
    """Print one line. Callers pass counts and scan numbers, never a repository name."""
    print(json.dumps({"at": stamp(), "event": event, **facts}, sort_keys=True), flush=True)


def role_for(salt, github_id, share):
    """Return a repository's side. The id survives a rename; the salt keeps the choice private."""
    digest = hmac.new(salt.encode(), str(github_id).encode(), hashlib.sha256).digest()
    return HELD_OUT if int.from_bytes(digest[:8], "big") < share * 2**64 else TRAINING


def github_repo(repo):
    """Return GitHub's record of a repository, following renames, or None when it is gone."""
    for attempt in range(4):
        result = subprocess.run(["gh", "api", f"repos/{repo}"], capture_output=True, text=True, check=False)
        if result.returncode == 0:
            row = json.loads(result.stdout)
            return {"id": row["id"], "repo": row["full_name"], "public": not row["private"],
                    "fork": row["fork"], "archived": row["archived"], "issues": row["has_issues"]}
        if re.search(r"HTTP (404|451)", result.stderr):
            return None
        time.sleep(5 * 4**attempt)
    raise RuntimeError("GitHub did not answer a repository lookup")


def months(after, cutoff_days, today):
    """Yield each whole month from ``after`` whose cutoff has passed."""
    start = date.fromisoformat(after)
    while True:
        until = (start.replace(day=1) + timedelta(days=32)).replace(day=1)
        as_of = until + timedelta(days=cutoff_days)
        if as_of > today:
            return
        yield {"merged_from": str(start), "merged_until": str(until), "as_of": str(as_of)}
        start = until


def key_of(window):
    return f'{window["merged_from"]}_{window["merged_until"]}'


class Queue:
    """The state file. Every change is saved before the lock is released."""

    def __init__(self, root):
        self.root = Path(root).resolve()
        self.path = self.root / "queue.json"
        self.lock = threading.RLock()
        self.state = read(self.path)
        self.config = {**DEFAULTS, **self.state["config"]}
        self.repos = self.state["repos"]

    @staticmethod
    def create(root, config=None):
        root = Path(root)
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        if (root / "queue.json").exists():
            raise ValueError("This directory already has a queue")
        unknown = set(config or {}) - set(DEFAULTS)
        if unknown:
            raise ValueError(f"Unknown settings: {sorted(unknown)}")
        write(root / "queue.json", {"config": config or {}, "repos": [], "salt": secrets.token_hex(32)})
        return Queue(root)

    def save(self):
        with self.lock:
            write(self.path, self.state)

    def note(self, **facts):
        with self.lock:
            self.state.update(facts)
            self.save()

    def find(self, github_id, repo):
        """Return an entry by GitHub id or by any name it has had."""
        for entry in self.repos:
            if github_id is not None and entry["id"] == github_id:
                return entry
            if repo.lower() in (name.lower() for name in entry["names"]):
                return entry
        return None

    def add(self, repo, selection, lookup=github_repo):
        """Queue a new repository. Returns why not, or None when it was added."""
        if not REPO.fullmatch(repo):
            raise ValueError("Invalid repository name")
        if self.find(None, repo):
            return "known"
        found = lookup(repo)
        if found is None:
            return "gone"
        if self.find(found["id"], found["repo"]):
            return "known"
        if not found["public"] or found["fork"] or found["archived"]:
            return "not_public_active"
        with self.lock:
            if self.find(found["id"], found["repo"]):  # another thread added it meanwhile
                return "known"
            self.repos.append({
                "id": found["id"], "repo": found["repo"], "names": sorted({repo, found["repo"]}),
                "selection": selection, "added_at": stamp(), "status": QUEUED, "attempts": 0, "scans": {},
                "role": role_for(self.state["salt"], found["id"], self.config["held_out_share"]),
                "issues_enabled": found["issues"],
            })
            self.save()
        return None

    def import_known(self, repo, role, corpus=None, lookup=github_repo):
        """Record a repository scanned elsewhere, or one the queue must never take.

        Its side is given, not drawn. ``corpus`` is the finished scan's corpus folder.
        """
        if role not in (TRAINING, HELD_OUT, EXCLUDED):
            raise ValueError("Unknown role")
        found = lookup(repo)
        entry = self.find(found and found["id"], repo)
        if entry:
            if entry["role"] != role:
                raise ValueError("A repository cannot change sides")
            return False
        scans = {}
        if corpus:
            scans[key_of(self.config["window"])] = {"status": DONE, "corpus": str(corpus), "imported": True}
        with self.lock:
            self.repos.append({
                "id": found and found["id"], "repo": found["repo"] if found else repo,
                "names": sorted({repo, found["repo"]} if found else {repo}), "selection": "imported",
                "added_at": stamp(), "status": DONE if corpus else REJECTED, "attempts": 0, "scans": scans, "role": role,
                "issues_enabled": found and found["issues"],
            })
            self.save()
        return True

    def recover(self):
        """Put back the work a stopped process left running. It resumes from its checkpoints."""
        with self.lock:
            for entry in self.repos:
                if entry["status"] == RUNNING:
                    entry["status"] = QUEUED
                for scan in entry["scans"].values():
                    if scan["status"] == RUNNING:
                        scan["status"] = QUEUED
            self.save()

    def take(self, at=None):
        """Return the next (number, entry, window): a new repository first, then a later month."""
        at = at or now()

        def ready(item):
            return item.get("not_before", "") <= stamp(at)

        with self.lock:
            for number, entry in enumerate(self.repos):
                if entry["status"] == QUEUED and ready(entry):
                    entry["status"] = RUNNING
                    self.save()
                    return number, entry, self.config["window"]
            for window in months(self.config["window"]["merged_until"], self.config["cutoff_days"], at.date()):
                for number, entry in enumerate(self.repos):
                    scan = entry["scans"].get(key_of(window), {"status": QUEUED, "attempts": 0})
                    if entry["status"] != DONE or scan["status"] != QUEUED or not ready(scan):
                        continue
                    entry["scans"][key_of(window)] = {**scan, "status": RUNNING}
                    self.save()
                    return number, entry, window
        return None

    def finish(self, entry, window, outcome, **facts):
        """Record a scan's end. A failure waits and is tried again, up to the limit."""
        first = window == self.config["window"]
        with self.lock:
            item = entry if first else entry["scans"][key_of(window)]
            if outcome == DONE:
                entry["scans"][key_of(window)] = {"status": DONE, "finished_at": stamp(), **facts}
                if first:
                    entry["status"] = DONE
            elif outcome == REJECTED:
                item.update(status=REJECTED, finished_at=stamp(), **facts)
            else:
                item["attempts"] = item.get("attempts", 0) + 1
                wait_minutes = self.config["retry_after_minutes"] * item["attempts"]
                item["not_before"] = stamp(now() + timedelta(minutes=wait_minutes))
                item["status"] = FAILED if item["attempts"] >= self.config["max_attempts"] else QUEUED
            self.save()
            return item["status"] if outcome == FAILED else outcome

    def finished(self, role):
        """Return the finished scans of one side: [{repo, window, as_of, corpus}]."""
        if role not in (TRAINING, HELD_OUT):
            raise ValueError("Only the training or held-out side can be exported")
        windows = {key_of(self.config["window"]): self.config["window"]}
        windows |= {key_of(w): w for w in months(self.config["window"]["merged_until"], self.config["cutoff_days"], now().date())}
        return [{"repo": entry["repo"], "github_id": entry["id"], "issues_enabled": entry["issues_enabled"], "corpus": scan["corpus"], **windows[key]}
                for entry in self.repos if entry["role"] == role
                for key, scan in sorted(entry["scans"].items()) if scan["status"] == DONE]

    def report(self, at=None):
        """Return progress as counts."""
        at = at or now()
        day = stamp(at - timedelta(days=1))
        first = key_of(self.config["window"])
        scans = [(key, scan) for entry in self.repos for key, scan in entry["scans"].items()]
        own = [(key, s) for key, s in scans if s["status"] == DONE and not s.get("imported")]
        finished = [s["finished_at"] for _, s in own]
        rejected = [e for e in self.repos if e["status"] == REJECTED and "finished_at" in e]
        ended = [*finished, *(e["finished_at"] for e in rejected), *filter(None, [self.state.get("started_at")])]
        since = max(ended, default=stamp(at))
        new = [s for key, s in own if key == first]
        return {
            "repos_scanned_24h": sum(s["finished_at"] >= day for s in new),
            "repos_scanned": len(new),
            "later_months_scanned": len(own) - len(new),
            "prs": sum(s["prs"] for _, s in own),
            "reworked_prs": sum(s["reworked_30d"] for _, s in own),
            "queued": sum(e["status"] == QUEUED for e in self.repos),
            "running": sum(e["status"] == RUNNING for e in self.repos) + sum(s["status"] == RUNNING for _, s in scans),
            "too_small": len(rejected),
            "failed": sum(e["status"] == FAILED for e in self.repos) + sum(s["status"] == FAILED for _, s in scans),
            "training_repos": sum(e["role"] == TRAINING and e["status"] == DONE for e in self.repos),
            "held_out_repos": sum(e["role"] == HELD_OUT and e["status"] == DONE for e in self.repos),
            "free_gb": shutil.disk_usage(self.root).free // 10**9,
            "hours_since_last_finish": round((at - datetime.fromisoformat(since)).total_seconds() / 3600, 1),
        }


class Runner:
    """Runs the scans. Stopping it leaves every scan resumable."""

    def __init__(self, queue, sdk=SDK, connect=Requests.from_env):
        self.queue = queue
        self.connect, self.connect_after, self.requests = connect, 0, None
        self.sdk = Path(sdk)
        self.commit = subprocess.check_output(["git", "-C", str(self.sdk), "rev-parse", "HEAD"], text=True).strip()
        self.stopping = threading.Event()
        self.children = set()

    def stop(self, *_):
        self.stopping.set()
        for child in list(self.children):
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass

    def run(self, command, log_file, timeout, env=None, cancelled=None):
        """Run a command in its own process group, so a timeout or a stop ends its children too.

        ``cancelled`` is an event that ends this command alone.
        """
        deadline = time.monotonic() + timeout
        with log_file.open("ab") as out:
            child = subprocess.Popen(command, stdout=out, stderr=out, start_new_session=True, env=env)
            self.children.add(child)
            try:
                if self.stopping.is_set():
                    os.killpg(child.pid, signal.SIGTERM)
                while True:
                    left = deadline - time.monotonic()
                    try:
                        return child.wait(timeout=max(0, min(left, 5) if cancelled else left))
                    except subprocess.TimeoutExpired:
                        if left > 5 and not (cancelled and cancelled.is_set()):
                            continue
                        os.killpg(child.pid, signal.SIGKILL)
                        child.wait()
                        return 124
            finally:
                self.children.discard(child)

    def prepare(self, entry, window):
        """Return the scan's work directory and manifest. Another SDK version starts it again."""
        slug = entry["repo"].replace("/", "__")
        work = self.queue.root / "scans" / key_of(window) / slug
        manifest = work / "manifest.json"
        plan = {
            "manifest_version": "hok-3725/queue-v1", "sdk_commit": self.commit, "label_definition": "cr-0.2.0",
            "horizons_days": [14, 30, 60], "as_of": window["as_of"] + "T00:00:00.000Z",
            "window": {k: window[k] for k in ("merged_from", "merged_until")},
            "repos": [{"repo": entry["repo"], "selection": entry["selection"], "status": "kept"}], "alternates": [],
        }
        if manifest.exists() and read(manifest) != plan:
            shutil.rmtree(work)
        work.mkdir(parents=True, exist_ok=True, mode=0o700)
        if not manifest.exists():
            write(manifest, plan)
        return work, manifest, slug

    def scan(self, entry, window):
        """Scan one repository over one window. Returns the outcome and its counts."""
        config = self.queue.config
        work, manifest, slug = self.prepare(entry, window)
        corpus = work / "corpus"
        timeout = config["repo_timeout_hours"] * 3600
        first = window == config["window"]
        if first and not (work / "jobs" / slug / "enumerate.json").exists():
            code = self.run(["node", f'--max-old-space-size={config["heap_mb"]}', str(self.sdk / "packages/scan/dist/cli.js"),
                             "corpus-enumerate", "--manifest", str(manifest), "--cache-dir", str(corpus)],
                            work / "enumerate.log", timeout)
            if code:
                return FAILED, {"stage": "enumerate", "exit": code}
            prs = read(corpus / slug / "enumeration.json")["prs"]
            if prs < config["min_prs"]:
                shutil.rmtree(work)
                return REJECTED, {"prs": prs}
        command = [sys.executable, "-u", str(self.sdk / "scripts/corpus/run-pilot.py"), "--manifest", str(manifest),
                   "--work-dir", str(work), "--sdk-dir", str(self.sdk), "--jobs", "1", "--heap-mb", str(config["heap_mb"])]
        for key, earlier in sorted(entry["scans"].items(), reverse=True):
            if earlier["status"] == DONE and key < key_of(window):
                command += ["--archive", earlier["corpus"]]
        code = self.run(command, work / "run.log", timeout)
        if code:
            return FAILED, {"stage": "scan", "exit": code}
        rows = read(corpus / slug / "corrective.cr-0.2.0.summary.json")["corrective_by_horizon"]["30"]
        return DONE, {"corpus": str(corpus), "prs": rows["rows"], "reworked_30d": rows["true"], "sdk_commit": self.commit}

    def work(self, number, entry, window):
        started = time.monotonic()
        log("scan_started", scan=number, window=key_of(window))
        try:
            outcome, facts = self.scan(entry, window)
        except (OSError, ValueError, KeyError, RuntimeError) as error:
            outcome, facts = FAILED, {"stage": type(error).__name__}
        if self.stopping.is_set() and outcome == FAILED:
            return  # left as running; recover() queues it again without counting an attempt
        status = self.queue.finish(entry, window, outcome, **(facts if outcome != FAILED else {}))
        log("scan_finished", scan=number, window=key_of(window), status=status, minutes=round((time.monotonic() - started) / 60),
            **{k: v for k, v in facts.items() if k in ("prs", "reworked_30d", "stage", "exit")})

    def refill(self):
        """Look for new candidates when few are left. Known repositories are never proposed."""
        queue, config = self.queue, self.queue.config
        waiting = sum(e["status"] == QUEUED for e in queue.repos)
        if waiting >= config["refill_below"] or queue.state.get("search_after", "") > stamp():
            return
        folder = queue.root / "discovery" / now().strftime("%Y-%m-%dT%H%M%S")
        folder.mkdir(parents=True, mode=0o700)
        write(folder / "known.json", sorted({name for e in queue.repos for name in e["names"]}))
        window = config["window"]
        code = self.run(["node", str(self.sdk / "scripts/corpus/discover-candidate-roster.mjs"), "--from", window["merged_from"],
                         "--until", window["merged_until"], "--pages", str(config["discovery_pages"]), "--size", str(config["roster_size"]),
                         "--exclude", str(folder / "known.json"), "--cache", str(folder / "cache"), "--out", str(folder / "roster.json")],
                        folder / "run.log", 6 * 3600)
        added = add_roster(queue, read(folder / "roster.json")["repos"]) if code == 0 else 0
        if self.stopping.is_set():
            return
        queue.note(search_after=stamp(now() + timedelta(days=1 if code else config["refill_every_days"])))
        log("candidates_searched", exit=code, added=added)

    def next(self):
        """Return the next thing to run: a repository somebody asked for, then the corpus queue."""
        if self.requests is None and self.connect and time.monotonic() >= self.connect_after:
            try:
                self.requests = self.connect(self, log)
                if self.requests is None:
                    self.connect = None  # this server is not set up for requests
            except Exception as error:  # noqa: BLE001 - the corpus queue runs without the site's
                self.connect_after = time.monotonic() + 600
                log("requests_off", error=type(error).__name__)
        try:
            if self.requests and (job := self.requests.take()):
                return self.requests.work, job
        except Exception as error:  # noqa: BLE001 - as above
            log("requests_failed", error=type(error).__name__)
        task = self.queue.take()
        return task and (self.work, *task)

    def loop(self, once=False, poll=60):
        queue, jobs = self.queue, self.queue.config["jobs"]
        queue.recover()
        queue.note(started_at=stamp())
        search, low_disk = None, False
        with ThreadPoolExecutor(jobs + 1) as pool:
            active = set()
            while not self.stopping.is_set():
                active = {f for f in active if not (f.done() and (f.result() or True))}
                if not once and (search is None or search.done()):
                    if search and search.exception():
                        log("candidate_search_failed", error=type(search.exception()).__name__)
                    search = pool.submit(self.refill)
                full = shutil.disk_usage(queue.root).free < queue.config["min_free_gb"] * 10**9
                if full and not low_disk:
                    log("low_disk")
                low_disk = full
                while len(active) < jobs and not full and (task := self.next()):
                    active.add(pool.submit(*task))
                if once and not active:
                    break
                if active:
                    wait(active, timeout=poll, return_when=FIRST_COMPLETED)
                else:
                    self.stopping.wait(poll)


def add_roster(queue, rows):
    """Queue a roster with one ordinary repository in every four, so any prefix keeps the mix."""
    ordinary = [r for r in rows if r["selection"] == "ordinary_traffic"]
    agents = [r for r in rows if r["selection"] != "ordinary_traffic"]
    added = 0
    while ordinary or agents:
        for row in [*agents[:3], *ordinary[:1]]:
            added += queue.add(row["repo"], row["selection"]) is None
        agents, ordinary = agents[3:], ordinary[1:]
    return added


def publish(report, topic=None, namespace=None):
    """Send the counts to CloudWatch, and by email through SNS."""
    import boto3  # only the server needs it

    if namespace:
        names = {"hours_since_last_finish": "HoursSinceLastFinish", "repos_scanned": "ReposScanned",
                 "queued": "ReposQueued", "failed": "ScansFailed", "free_gb": "FreeDiskGB"}
        boto3.client("cloudwatch").put_metric_data(
            Namespace=namespace, MetricData=[{"MetricName": name, "Value": report[key]} for key, name in names.items()])
    if topic:
        lines = [f'{key.replace("_", " ")}: {value:,}' for key, value in report.items()]
        boto3.client("sns").publish(TopicArn=topic, Subject="Rework Risk scans: daily report", Message="\n".join(lines))


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", type=Path, required=True, help="private folder outside any git checkout")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init").add_argument("--config", type=Path, help="JSON that overrides the defaults")
    commands.add_parser("add").add_argument("roster", type=Path, help="output of discover-candidate-roster.mjs")
    known = commands.add_parser("import", help="record repositories scanned elsewhere, or never to scan")
    known.add_argument("--repos", type=Path, required=True, help="JSON list of names")
    known.add_argument("--role", choices=(TRAINING, HELD_OUT, EXCLUDED), required=True)
    known.add_argument("--corpus", type=Path, help="corpus folder that holds their finished scans")
    commands.add_parser("run").add_argument("--once", action="store_true", help="stop when nothing is ready")
    report = commands.add_parser("report")
    report.add_argument("--sns-topic")
    report.add_argument("--metrics-namespace")
    export = commands.add_parser("export", help="list one side's finished scans")
    export.add_argument("--role", choices=(TRAINING, HELD_OUT), required=True)
    export.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    if args.command == "init":
        Queue.create(args.root, read(args.config) if args.config else None)
        return 0
    queue = Queue(args.root)
    if args.command == "report":
        counts = queue.report()
        print(json.dumps(counts))
        if args.sns_topic or args.metrics_namespace:
            publish(counts, args.sns_topic, args.metrics_namespace)
        return 0
    if args.command == "export":
        rows = queue.finished(args.role)
        write(args.out, rows)
        print(f"{len(rows)} scans")
        return 0

    # Everything below changes the queue, so it must not run beside the service.
    held = (queue.root / ".lock").open("a")
    try:
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        parser.error("The queue is in use. Stop the service first")
    queue = Queue(args.root)
    if args.command == "add":
        print(f'{add_roster(queue, read(args.roster)["repos"])} added')
    elif args.command == "import":
        names, count = read(args.repos), 0
        for name in names:
            corpus = args.corpus and args.corpus.resolve()
            if corpus and not (corpus / name.replace("/", "__") / "corrective.cr-0.2.0.jsonl.gz").is_file():
                parser.error("A listed repository has no finished scan in --corpus")
            count += queue.import_known(name, args.role, corpus)
        print(f"{count} of {len(names)} imported")
    else:
        runner = Runner(queue)
        for name in (signal.SIGTERM, signal.SIGINT):
            signal.signal(name, runner.stop)
        runner.loop(once=args.once)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
