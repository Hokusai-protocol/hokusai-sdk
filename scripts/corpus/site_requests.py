"""Backtests people ask for on the site, run ahead of the corpus queue (HOK-3738).

The site owns the queue. The server claims one public repository at a time, keeps the claim
alive while it works, and ends it as complete or failed with a reason. For each one it builds
the scored report the live Check's model gives, and puts it in the staging bucket. A separate
job publishes it: this server holds no site or report-store credential.

- A repository gets its training or held-out side before anything is collected.
- A report's readings cost at most ``cap_usd``, and a day's at most ``daily_usd``. The cap is
  set aside before a repository is claimed, so the day's limit is never passed.
- Where the model may not score, or stops at the cap, the report goes out without scores. The
  reason is never published or logged with a name.
- Nothing is claimed while the GitHub token cannot see PR mentions. Requests wait on the site.
- A restart picks its claims up again. Readings already paid for are kept.

Logs carry counts and codes, never a repository name.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

SELECTION = "user_request"
SETTINGS = {
    "cap_usd": 6.0,
    "daily_usd": 50.0,
    "max_prs": 2000,
    "lookback_days": 365,
    "min_age_days": 30,  # every PR in a report is old enough to have a 30-day outcome
    "min_prs": 300,  # as for the corpus reports
    "max_repo_gb": 10,
    "max_report_mb": 40,  # the site's hosted limit
    "timeout_hours": 24,
    "tries": 3,
    "retry_minutes": 5,
    "renew_minutes": 5,
    "publish_minutes": 30,
    "token_check_minutes": 10,
}
ROSTER = "fixtures/arbiter/corpus/hok-3627-candidate-roster.json"
REQUIRED = ("REQUESTS_URL", "REQUESTS_TOKEN_SECRET_ID", "TINKER_SECRET_ID", "MODEL_S3_URI", "MODEL_SHA256",
            "REPORT_BUCKET", "SCORER_DIR", "SCORER_PYTHON")
# report-scored's exit codes
REFUSED, STEP_FAILED, AT_CAP = 2, 3, 4


class Lost(Exception):
    """The site gave the claim to somebody else, or the repository is finished."""


class Stopped(Exception):
    """The service is stopping. The job stays on disk and goes on after the restart."""


class Ended(Exception):
    """The repository cannot have a report. ``reason`` is one of the site's failure codes."""

    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def gh_json(*args):
    """Call the GitHub API. Returns None when the repository is gone or hidden."""
    for attempt in range(4):
        result = subprocess.run(["gh", "api", *args], capture_output=True, text=True, check=False)
        if result.returncode == 0:
            return json.loads(result.stdout)
        if re.search(r"HTTP (404|451)", result.stderr):
            return None
        time.sleep(5 * 4**attempt)
    raise RuntimeError("GitHub did not answer")


def repository(repo):
    row = gh_json(f"repos/{repo}")
    return row and {"id": row["id"], "public": not row["private"], "size_kb": row["size"]}


def merged_prs(repo, start, end):
    query = f"repo:{repo} is:pr is:merged merged:{start:%Y-%m-%dT%H:%M:%SZ}..{end:%Y-%m-%dT%H:%M:%SZ}"
    found = gh_json("graphql", "-f", "query=query($q:String!){search(query:$q,type:ISSUE,first:1){issueCount}}", "-f", f"q={query}")
    return found["data"]["search"]["issueCount"]


# The PR that the corpus scans check too (MENTIONS_PROBE in packages/scan/src/corpus/label.ts).
MENTIONS_QUERY = """query{repository(owner:"facebook",name:"react"){pullRequest(number:13968){
timelineItems(itemTypes:[CROSS_REFERENCED_EVENT],first:1){nodes{__typename}}}}}"""


def sees_mentions():
    """Whether the GitHub token can see PR mentions, checked on a public PR with dozens of them.

    GitHub leaves mentions out, with no error, for some fine-grained tokens. A report made with
    one misses every fix found through an issue, and its rework rate is too low (HOK-3751).
    Raises when GitHub does not answer. It makes one call, because the corpus queue waits for it.
    """
    result = subprocess.run(["gh", "api", "graphql", "-f", f"query={MENTIONS_QUERY}"], capture_output=True, text=True, check=False, timeout=60)
    if result.returncode != 0:
        raise RuntimeError("GitHub did not answer")
    return bool(json.loads(result.stdout)["data"]["repository"]["pullRequest"]["timelineItems"]["nodes"])


class Site:
    """The site's queue, over its one narrow route."""

    def __init__(self, url, token):
        self.url, self.token = url, token

    def call(self, action, **fields):
        """Return (status, body). Raises OSError when the site cannot be reached."""
        request = urllib.request.Request(
            self.url, data=json.dumps({"action": action, **fields}).encode(), method="POST",
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json", "User-Agent": "hokusai-scan-server"})
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, json.loads(response.read())
        except urllib.error.HTTPError as error:
            try:
                return error.code, json.loads(error.read())
            except ValueError:
                return error.code, {}


class Aws:
    """The server's own access: read two secrets and the model file, write staged reports."""

    def __init__(self):
        import boto3  # only the server needs it

        self.secrets, self.s3 = boto3.client("secretsmanager"), boto3.client("s3")

    def secret(self, name):
        value = self.secrets.get_secret_value(SecretId=name)["SecretString"].strip()
        if not value or value == "unset":
            raise RuntimeError("A secret has not been set")
        return value

    def fetch(self, uri):
        bucket, key = uri.removeprefix("s3://").split("/", 1)
        return self.s3.get_object(Bucket=bucket, Key=key)["Body"].read()

    def put(self, bucket, key, body):
        self.s3.put_object(Bucket=bucket, Key=key, Body=body, ContentType="application/json", ChecksumAlgorithm="SHA256")


class Requests:
    """Claims requested repositories and sees each one through to its end."""

    def __init__(self, runner, env, log, *, aws=None, site=None, lookup=repository, count=merged_prs, mentions=sees_mentions, add_lookup=None, settings=None):
        self.runner, self.env, self.log = runner, env, log
        self.settings = {**SETTINGS, **(settings or {})}
        self.root = runner.queue.root / "requests"
        self.root.mkdir(exist_ok=True, mode=0o700)
        self.aws = aws or Aws()
        self.site = site or Site(env["REQUESTS_URL"], self.aws.secret(env["REQUESTS_TOKEN_SECRET_ID"]))
        self.lookup, self.count, self.mentions, self.add_lookup = lookup, count, mentions, add_lookup
        self.mentions_seen, self.mentions_after = False, 0
        self.lock = threading.Lock()
        self.model = self._model()
        # Work a stopped process left. It goes on under the same claim.
        self.left = sorted(self.root.glob("*/job.json"))
        self.daily_limit_logged = None
        self.reachable = True

    @classmethod
    def from_env(cls, runner, log, env=os.environ):
        """Return None when this server is not set up for requests. It then only builds the corpus."""
        if not all(env.get(name) for name in REQUIRED):
            return None
        return cls(runner, env, log)

    def _model(self):
        """Fetch the model file once, and use it only when its hash is the pinned one."""
        path = self.root / f'model-{self.env["MODEL_SHA256"]}.json'
        body = path.read_bytes() if path.exists() else self.aws.fetch(self.env["MODEL_S3_URI"])
        if hashlib.sha256(body).hexdigest() != self.env["MODEL_SHA256"]:
            raise RuntimeError("The model file is not the pinned one")
        path.write_bytes(body)
        return path

    # ------------------------------------------------------------------ spend

    def _spend(self, lease=None, usd=None):
        """Return today's spend in dollars. With a lease, first record what its report costs.

        A report counts on the day it was claimed, however long it runs.
        """
        path, today = self.root / "spend.json", f"{datetime.now(timezone.utc):%Y-%m-%d}"
        with self.lock:
            days = json.loads(path.read_text()) if path.exists() else {}
            if lease:
                day = next((d for d in days if lease in days[d]), today)
                days.setdefault(day, {})[lease] = usd
                pending = path.with_suffix(".partial")
                pending.write_text(json.dumps({d: days[d] for d in sorted(days)[-60:]}, indent=1))
                pending.replace(path)
            return sum(days.get(today, {}).values())

    def _affordable(self):
        ok = self._spend() + self.settings["cap_usd"] <= self.settings["daily_usd"] + 1e-9
        today = f"{datetime.now(timezone.utc):%Y-%m-%d}"
        if not ok and self.daily_limit_logged != today:
            self.daily_limit_logged = today
            self.log("requests_daily_limit")
        return ok

    # ------------------------------------------------------------------ the claim

    def _token_works(self):
        """Check the token until it passes once. The service reads it only when it starts."""
        if not self.mentions_seen and time.monotonic() >= self.mentions_after:
            self.mentions_after = time.monotonic() + self.settings["token_check_minutes"] * 60
            try:
                self.mentions_seen = self.mentions()
                if not self.mentions_seen:
                    self.log("requests_token_cannot_see_mentions")
            except Exception as error:  # noqa: BLE001 - no answer is not a pass
                self.log("requests_token_unchecked", error=type(error).__name__)
        return self.mentions_seen

    def take(self):
        """Return the next job, or None. A site that is down never stops the corpus queue."""
        if not self._token_works():
            return None
        while self.left:
            path = self.left.pop(0)
            job = json.loads(path.read_text())
            try:
                status, _ = self.site.call("renew", leaseId=job["lease"])
            except (OSError, ValueError):
                self.left.insert(0, path)
                return None
            if status == 200:
                return job
            if status == 409:
                self._clear(path.parent)
                continue
            self.left.insert(0, path)
            return None
        if not self._affordable():
            return None
        try:
            status, body = self.site.call("claim")
        except (OSError, ValueError):
            status, body = 0, {}
        if self.reachable != (status == 200):
            self.reachable = status == 200
            self.log("requests_reachable" if self.reachable else "requests_unreachable", http=status)
        if status != 200:
            return None
        claimed = body.get("job")
        if not claimed:
            return None
        job = {"lease": claimed["leaseId"], "github_id": str(claimed["githubId"]), "repo": f'{claimed["githubOrg"]}/{claimed["githubRepo"]}',
               "as_of": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}", "commit": self.runner.commit}
        if not re.fullmatch(r"\d+", job["github_id"]) or not re.fullmatch(r"[\w.-]+/[\w.-]+", job["repo"]):
            self.site.call("fail", leaseId=job["lease"], reason="scan_failed")
            return None
        folder = self._folder(job)
        self._clear(folder)
        folder.mkdir(exist_ok=True, mode=0o700)
        (folder / "job.json").write_text(json.dumps(job))
        self._spend(job["lease"], self.settings["cap_usd"])
        return job

    def _folder(self, job):
        return self.root / job["github_id"]

    def _clear(self, folder):
        """Delete a repository's text. Paid readings stay: they are numbers and hashes."""
        if not folder.exists():
            return
        cache = folder / "out/score-cache"
        kept = folder / "score-cache"
        if cache.exists():
            shutil.rmtree(kept, ignore_errors=True)
            cache.rename(kept)
        for path in folder.iterdir():
            if path != kept:
                shutil.rmtree(path) if path.is_dir() else path.unlink()

    # ------------------------------------------------------------------ the work

    def work(self, job):
        """Run one job to its end. Whatever happens, the claim is ended or left for a restart."""
        started = time.monotonic()
        self.log("request_started")
        over, lost = threading.Event(), threading.Event()
        beat = threading.Thread(target=self._heartbeat, args=(job, over, lost), daemon=True)
        beat.start()
        outcome, facts = "scan_failed", {}
        try:
            facts = self._report(job, lost)
            outcome = "done"
        except Ended as ended:
            outcome = ended.reason
        except Lost:
            outcome = "lost"
        except Stopped:
            return
        except Exception as error:  # noqa: BLE001 - one repository never stops the server
            if self.runner.stopping.is_set():
                return
            facts = {"error": type(error).__name__}
        finally:
            over.set()
        if outcome not in ("done", "lost"):
            self._tell(job, "fail", reason=outcome)
        try:
            self._settle(job)
        except (OSError, ValueError, KeyError):
            pass  # the whole cap stays counted
        self._clear(self._folder(job))
        self.log("request_finished", outcome=outcome, minutes=round((time.monotonic() - started) / 60), **facts)

    def _tell(self, job, action, **fields):
        """Tell the site. After a few tries the claim is left to run out."""
        for attempt in range(4):
            try:
                status, body = self.site.call(action, leaseId=job["lease"], **fields)
                if status < 500:
                    return status, body
            except (OSError, ValueError):
                pass
            if self.runner.stopping.wait(2 * 3**attempt):
                break
        return 0, {}

    def _heartbeat(self, job, over, lost):
        while not over.wait(self.settings["renew_minutes"] * 60):
            try:
                if self.site.call("renew", leaseId=job["lease"])[0] == 409:
                    lost.set()
                    return
            except (OSError, ValueError):
                pass  # the claim outlasts several missed beats

    def _check(self, lost):
        if self.runner.stopping.is_set():
            raise Stopped
        if lost.is_set():
            raise Lost

    def _report(self, job, lost):
        settings, repo = self.settings, job["repo"]
        found = self.lookup(repo)
        if not found or not found["public"] or str(found["id"]) != job["github_id"]:
            raise Ended("not_public")
        if found["size_kb"] > settings["max_repo_gb"] * 1_000_000:
            raise Ended("too_large")
        as_of = datetime.fromisoformat(job["as_of"].replace("Z", "+00:00"))
        window = (as_of - timedelta(days=settings["lookback_days"]), as_of - timedelta(days=settings["min_age_days"]))
        if self.count(repo, *window) < settings["min_prs"]:
            raise Ended("too_small")
        # The side is drawn here, before anything is collected. A known repository keeps its own.
        self.runner.queue.add(repo, SELECTION, *([self.add_lookup] if self.add_lookup else []))

        folder = self._folder(job)
        if job["commit"] != self.runner.commit:  # one report never mixes two SDK versions
            self._clear(folder)
            job["commit"] = self.runner.commit
            (folder / "job.json").write_text(json.dumps(job))
        out = folder / "out"
        out.mkdir(exist_ok=True, mode=0o700)
        if (folder / "score-cache").exists() and not (out / "score-cache").exists():
            (folder / "score-cache").rename(out / "score-cache")

        code = self._run(self._scored(job, out), folder, lost, secret=True)
        scored = code == 0
        if not scored:
            log = (folder / "run.log").read_text(errors="replace")[-4000:]
            if code != AT_CAP and not (code == REFUSED and "in_training_or_holdout:" in log):
                raise Ended("too_large" if code == 124 else "scan_failed")
        report = out / "report.json"
        if not scored:
            report = folder / "unscored.json"
            code = self._run(self._unscored(job, report, folder / "unscored-state"), folder, lost)
            if code:
                raise Ended("too_large" if code == 124 else "scan_failed")
        prs = self._stage(job, report)
        self._publish(job, lost)
        return {"prs": prs, "scored": scored}

    def _node(self, *args):
        return ["node", f'--max-old-space-size={self.runner.queue.config["heap_mb"]}', str(self.runner.sdk / "packages/scan/dist/cli.js"), *args]

    def _window_args(self, job):
        settings = self.settings
        return ["--as-of", job["as_of"], "--lookback-days", str(settings["lookback_days"]),
                "--min-age-days", str(settings["min_age_days"]), "--max-prs", str(settings["max_prs"])]

    def _scored(self, job, out):
        return self._node("report-scored", job["repo"], "--out", str(out), "--model", str(self.model),
                          "--pipeline-dir", self.env["SCORER_DIR"], "--python", self.env["SCORER_PYTHON"],
                          "--cap-usd", str(self.settings["cap_usd"]), "--exclude-corpus-manifest", str(self.runner.sdk / ROSTER), *self._window_args(job))

    def _unscored(self, job, report, state):
        return self._node("report", job["repo"], "--integration-mode", "direct", "--report-v2", "--out", str(report),
                          "--state-dir", str(state), "--wait-on-rate-limit", *self._window_args(job))

    def _run(self, command, folder, lost, secret=False):
        """Run a report command. A failed step is tried again and goes on from its checkpoint."""
        temporary = folder / "tmp"  # clones go to the data disk, not the small system disk
        for attempt in range(self.settings["tries"]):
            self._check(lost)
            shutil.rmtree(temporary, ignore_errors=True)
            temporary.mkdir(mode=0o700)
            env = {**os.environ, "TMPDIR": str(temporary)}
            if secret:
                env["TINKER_API_KEY"] = self.aws.secret(self.env["TINKER_SECRET_ID"])
            (folder / "run.log").unlink(missing_ok=True)
            code = self.runner.run(command, folder / "run.log", self.settings["timeout_hours"] * 3600, env=env, cancelled=lost)
            self._check(lost)
            if code in (0, REFUSED, AT_CAP, 124):
                return code
            if attempt + 1 < self.settings["tries"]:
                self.runner.stopping.wait(self.settings["retry_minutes"] * 60)
        return code

    def _settle(self, job):
        """Replace the amount set aside with what the readings cost. Keep it when that is unknown."""
        out = self._folder(job) / "out"
        state = out / "scored-report-state.json"
        scoring = json.loads(state.read_text()).get("scoring") if state.exists() else None
        if scoring:
            self._spend(job["lease"], scoring["spent_usd"])
        elif not any((out / "score-cache").glob("*.jsonl")):
            self._spend(job["lease"], 0.0)

    def _stage(self, job, report):
        payload = json.loads(report.read_bytes())
        identity = payload["repo"]
        if payload["schema_version"] != "arbiter_report/v2" or f'{identity["owner"]}/{identity["name"]}'.casefold() != job["repo"].casefold():
            raise ValueError("The report is not for this repository")
        if len(payload["prs"]) < self.settings["min_prs"]:
            raise Ended("too_small")
        body = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode()
        if len(body) > self.settings["max_report_mb"] * 1024 * 1024:
            raise Ended("too_large")
        self.aws.put(self.env["REPORT_BUCKET"], f'reports/requests/{job["lease"]}.json', body)
        return len(payload["prs"])

    def _publish(self, job, lost):
        """Wait for the publishing job. The site completes a request only once its report is public."""
        deadline = time.monotonic() + self.settings["publish_minutes"] * 60
        while True:
            self._check(lost)
            status, body = self._tell(job, "complete")
            if status == 200:
                return
            if status == 409 and body.get("error") == "lost":
                raise Lost
            if time.monotonic() > deadline:
                raise Ended("scan_failed")
            self.runner.stopping.wait(min(15, self.settings["publish_minutes"] * 60))
