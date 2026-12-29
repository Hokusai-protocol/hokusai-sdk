"""Write one private repository's report on a server that exists only for it (HOK-3550).

The launcher starts the server with one lease and nothing else. This asks the site which
repository the lease is for, builds the scored report the live Check's model gives, stages it
for publishing, and exits. The server then shuts down, which destroys its encrypted disk.

- The site checks consent on every call. The job asks every minute, and when consent is gone it
  kills the work, deletes everything and stages nothing.
- GitHub tokens are for this one repository and last an hour. They are replaced in a file that
  git and gh read, so none is on a command line, in an environment or in a clone's config.
- The site handles payment. This says how many PRs were scored, and is never told a price.

Logs carry counts and codes, never a repository name.

Run: LEASE_ID=... python3 private_report.py <work directory>
"""

import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

from site_requests import AT_CAP, REFUSED, ROSTER, Aws, Site

SETTINGS = {
    # The most a 2,000-PR report's readings cost is about $8. A paid report is never published without scores.
    "cap_usd": 12.0,
    "max_prs": 2000,  # the auth service prices a report by the same limits
    "lookback_days": 365,
    "min_age_days": 30,
    "max_report_mb": 40,  # the site's hosted limit
    "timeout_hours": 20,  # the server stops itself after 24
    "tries": 3,
    "retry_seconds": 300,
    "check_seconds": 60,
    "token_minutes": 30,
    "publish_minutes": 30,
    "poll_seconds": 15,
}


class Ended(Exception):
    """There will be no report. ``told`` is true when the site already knows."""

    def __init__(self, reason, told=False):
        super().__init__(reason)
        self.reason, self.told = reason, told


def log(event, **facts):
    print(json.dumps({"at": f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%S+00:00}", "event": event, **facts}), flush=True)


class Job:
    def __init__(self, work, env, *, aws=None, site=None, settings=None):
        self.work, self.env = Path(work), env
        self.settings = {**SETTINGS, **(settings or {})}
        self.aws = aws or Aws()
        self.site = site or Site(env["REQUESTS_URL"], self.aws.secret(env["REQUESTS_TOKEN_SECRET_ID"]))
        self.lease = env["LEASE_ID"]
        self.sdk = Path(__file__).resolve().parents[2]
        self.over, self.stop, self.why = threading.Event(), threading.Event(), None

    # ------------------------------------------------------------------ the site

    def ask(self, action, tries=6, **fields):
        """Return the site's answer. Its refusal ends the job; silence is tried again."""
        for attempt in range(tries):
            try:
                status, body = self.site.call(action, leaseId=self.lease, **fields)
            except (OSError, ValueError):
                status, body = 0, {}
            if status == 200:
                return body
            if status == 409 and body.get("error") == "not_stored":
                return None
            if status == 409:
                raise Ended(body.get("error", "lost"), told=True)
            if attempt + 1 < tries:
                time.sleep(min(60, self.settings["poll_seconds"] * 2**attempt))
        raise Ended("scan_failed")

    def _watch(self):
        """Ask every minute whether to go on, and replace the GitHub token before it runs out."""
        renewed = last_answer = time.monotonic()
        while not self.over.wait(self.settings["check_seconds"]):
            try:
                self.ask("renew", tries=1)
                last_answer = time.monotonic()
                if time.monotonic() - renewed > self.settings["token_minutes"] * 60:
                    self._save_token()
                    renewed = time.monotonic()
            except Ended as ended:
                # A site that is down for a while doesn't end the job. The lease lasts 30 minutes.
                if ended.told or time.monotonic() - last_answer > 25 * 60:
                    self.why = ended
                    self.stop.set()
                    return

    def _check(self):
        if self.stop.is_set():
            raise self.why

    # ------------------------------------------------------------------ GitHub access

    def _save_token(self):
        token = self.ask("token", tries=3)["token"]
        pending = self.token.with_suffix(".new")
        pending.touch(mode=0o600)
        pending.write_text(token)
        pending.replace(self.token)

    def _github(self):
        """Set up gh and git to read the token file on each use."""
        folder = self.work / "github"
        folder.mkdir(mode=0o700)
        self.token = folder / "token"
        self._save_token()
        gh = shutil.which("gh", path=self.env["PATH"])
        for name, body in {
            "gh": f'export GH_TOKEN="$(cat "{self.token}")"\nexec "{gh}" "$@"\n',
            "git-credential-lease": f'[ "$1" = get ] && printf "username=x-access-token\\npassword=%s\\n" "$(cat "{self.token}")"\nexit 0\n',
        }.items():
            (folder / name).write_text("#!/bin/sh\n" + body)
            (folder / name).chmod(0o700)
        (folder / "gitconfig").write_text(f'[credential "https://github.com"]\n\thelper = "{folder}/git-credential-lease"\n')
        return {
            "PATH": f'{folder}:{self.env["PATH"]}',
            "GIT_CONFIG_GLOBAL": str(folder / "gitconfig"),
            "GIT_TERMINAL_PROMPT": "0",
            "GITHUB_TOKEN": "read-from-the-token-file",  # the scan wants one set; the gh above never uses it
        }

    # ------------------------------------------------------------------ the work

    def run(self):
        started = time.monotonic()
        outcome, facts = "scan_failed", {}
        try:
            facts = self._report()
            outcome = "done"
        except Ended as ended:
            outcome = ended.reason
            if not ended.told:
                self._fail(ended.reason)
        except Exception as error:  # noqa: BLE001 - its text may name the repository
            facts = {"error": type(error).__name__}
            self._fail("scan_failed")
        finally:
            self.over.set()
            for path in self.work.iterdir():
                shutil.rmtree(path, ignore_errors=True) if path.is_dir() else path.unlink()
        log("private_report_finished", outcome=outcome, minutes=round((time.monotonic() - started) / 60), **facts)
        return outcome

    def _fail(self, reason):
        try:
            self.ask("fail", reason=reason)
        except Ended:
            pass  # the lease runs out, and the site ends the report after three

    def _model(self):
        path = self.work / "model.json"
        body = self.aws.fetch(self.env["MODEL_S3_URI"])
        if hashlib.sha256(body).hexdigest() != self.env["MODEL_SHA256"]:
            raise RuntimeError("The model file is not the pinned one")
        path.write_bytes(body)
        return path

    def _report(self):
        settings = self.settings
        model = self._model()
        job = self.ask("start")
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", job["repo"]):
            raise ValueError("Not a repository name")
        log("private_report_started")
        threading.Thread(target=self._watch, daemon=True).start()
        consent = self.work / "consent.json"
        consent.write_text(json.dumps(job["consent"]))
        temporary = self.work / "tmp"
        env = {**self.env, **self._github(), "TMPDIR": str(temporary), "TINKER_API_KEY": self.aws.secret(self.env["TINKER_SECRET_ID"])}
        out = self.work / "out"
        out.mkdir(mode=0o700)
        command = [
            "node", "--max-old-space-size=6144", str(self.sdk / "packages/scan/dist/cli.js"), "report-scored", job["repo"],
            "--out", str(out), "--model", str(model), "--consent", str(consent),
            "--pipeline-dir", self.env["SCORER_DIR"], "--python", self.env["SCORER_PYTHON"],
            "--cap-usd", str(settings["cap_usd"]), "--exclude-corpus-manifest", str(self.sdk / ROSTER),
            "--as-of", f"{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%SZ}", "--lookback-days", str(settings["lookback_days"]),
            "--min-age-days", str(settings["min_age_days"]), "--max-prs", str(settings["max_prs"]),
        ]
        deadline = time.monotonic() + settings["timeout_hours"] * 3600
        for attempt in range(settings["tries"]):
            shutil.rmtree(temporary, ignore_errors=True)
            temporary.mkdir(mode=0o700)
            code = self._command(command, env, deadline)
            if code in (0, REFUSED, AT_CAP):
                break
            step = self._failed_step(out)
            log("private_report_step_failed", attempt=attempt + 1, step=step, refused_by_github=self._refused(out, step))
            if attempt + 1 < settings["tries"]:
                self.stop.wait(settings["retry_seconds"])
                self._check()
        if code:
            log("private_report_no_scores", code=code)
            raise Ended("scan_failed")

        body = (out / "report.json").read_bytes()
        report = json.loads(body)
        identity = report["repo"]
        if report["schema_version"] != "arbiter_report/v2" or f'{identity["owner"]}/{identity["name"]}'.casefold() != job["repo"].casefold():
            raise ValueError("The report is not for this repository")
        scored = json.loads((out / "scored-report-state.json").read_text())["scoring"]["rows"]
        body = json.dumps(report, separators=(",", ":"), ensure_ascii=False).encode()
        if len(body) > settings["max_report_mb"] * 1024 * 1024:
            raise Ended("too_large")
        if not scored:
            raise Ended("too_small")
        self.ask("renew")  # the last check of consent before anything leaves this server
        self._check()
        self.aws.put(self.env["REPORT_BUCKET"], f"reports/private/{self.lease}.json", body)
        self._complete(scored)
        return {"prs": len(report["prs"]), "scored": scored}

    def _complete(self, scored):
        """Wait until the report is stored. The site then charges for it and ends the lease."""
        deadline = time.monotonic() + self.settings["publish_minutes"] * 60
        while self.ask("complete", scoredPrs=scored) is None:
            if time.monotonic() > deadline:
                raise Ended("scan_failed")
            time.sleep(self.settings["poll_seconds"])

    def _failed_step(self, out):
        """The name of the step that failed: one of the scanner's own words."""
        try:
            steps = json.loads((out / "scored-report-state.json").read_text())["steps"]
            return next((name for name, step in steps.items() if step["status"] == "failed"), None)
        except (OSError, ValueError, KeyError):
            return None

    def _refused(self, out, step):
        """Whether GitHub said, in the step that failed, that the App lacks a permission. The message itself may name the repository."""
        return any(b"Resource not accessible by integration" in path.read_bytes() for path in out.rglob(f"{step}.log"))

    def _command(self, command, env, deadline):
        """Run the scan in its own process group, so stopping it ends its children too."""
        with (self.work / "run.log").open("wb") as out:
            child = subprocess.Popen(command, stdout=out, stderr=out, start_new_session=True, env=env)
            try:
                while True:
                    try:
                        return child.wait(timeout=0.5)
                    except subprocess.TimeoutExpired:
                        self._check()
                        if time.monotonic() > deadline:
                            raise Ended("too_large") from None
            finally:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                child.wait()


if __name__ == "__main__":
    os.umask(0o077)
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    sys.exit(0 if Job(folder, dict(os.environ)).run() == "done" else 1)
