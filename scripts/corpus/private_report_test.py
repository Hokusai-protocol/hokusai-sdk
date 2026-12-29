"""Tests for private_report.py. Run: python3 -m unittest discover -s scripts/corpus -p '*_test.py'"""

import contextlib
import hashlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import private_report as pr  # noqa: E402

MODEL = b'{"format": "test"}'
CONSENT = {"who": "ann", "repo": "Acme/Secret-App", "when": "2026-12-28T10:00:00Z", "disclosure_version": "1"}
# Stands in for hokusai-scan. MODE decides what happens.
FAKE_NODE = """#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys, time
a = sys.argv[3:]
out, mode = pathlib.Path(a[a.index("--out") + 1]), os.environ["MODE"]
calls = pathlib.Path(os.environ["CALLS"])
seen = len(calls.read_text().splitlines()) if calls.exists() else 0
ask = subprocess.run(["git", "credential", "fill"], input="protocol=https\\nhost=github.com\\n\\n", capture_output=True, text=True).stdout
with calls.open("a") as f:
    f.write(json.dumps({"args": a, "env": dict(os.environ), "gh": subprocess.run(["gh", "x"], capture_output=True, text=True).stdout.strip(),
                        "git": ask, "consent": json.load(open(a[a.index("--consent") + 1]))}) + "\\n")
print("reading Acme/Secret-App")
if mode == "slow": subprocess.run(["sleep", "30"])
if mode == "refused": sys.exit(2)
if mode == "cap": sys.exit(4)
if mode == "broken" or (mode == "flaky" and not seen):
    (out / "scored-report-state.json").write_text(json.dumps({"steps": {"plan": {"status": "done"}, "ci": {"status": "failed"}}})); (out / os.environ.get("REFUSED_LOG", "ci.log")).write_text("Acme/Secret-App: Resource not accessible by integration"); sys.exit(3)
(out / "scored-report-state.json").write_text(json.dumps({"steps": {}, "scoring": {"rows": 0 if mode == "empty" else 41, "spent_usd": 1}}))
(out / "report.json").write_text(json.dumps({"schema_version": "arbiter_report/v2", "repo": {"owner": "acme" if mode != "other" else "b", "name": "secret-app"}, "prs": [0] * 43}))
"""


class Fake:
    """The site and AWS. ``refuse`` maps an action to the 409 it answers with."""

    def __init__(self):
        self.calls, self.staged, self.refuse, self.down, self.stored_after, self.tokens = [], {}, {}, 0, 1, 0

    def call(self, action, leaseId, **fields):  # noqa: N803 - the site's field name
        assert leaseId == "lease-1"
        self.calls.append((action, fields))
        if self.down:
            self.down -= 1
            raise OSError
        if action in self.refuse:
            return 409, {"error": self.refuse[action]}
        if action == "start":
            return 200, {"githubId": "7", "repo": "Acme/Secret-App", "consent": CONSENT}
        if action == "token":
            self.tokens += 1
            return 200, {"token": f"ghs_{self.tokens}"}
        if action == "complete":
            assert self.staged
            self.stored_after -= 1
            if self.stored_after >= 0:
                return 409, {"error": "not_stored"}
        return 200, {"ok": True}

    def secret(self, name):
        return f"value of {name}"

    def fetch(self, _):
        return MODEL

    def put(self, bucket, key, body):
        self.staged[key] = json.loads(body)

    def did(self, action):
        return [fields for name, fields in self.calls if name == action]


class PrivateReportTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        base = Path(folder.name).resolve()
        self.work, bin_dir, self.log = base / "work", base / "bin", base / "calls"
        self.work.mkdir()
        bin_dir.mkdir()
        for name, body in {"node": FAKE_NODE, "gh": '#!/bin/sh\necho "$GH_TOKEN"\n'}.items():
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        self.env = {
            "PATH": f"{bin_dir}:{os.environ['PATH']}", "HOME": str(base), "CALLS": str(self.log), "MODE": "good", "LEASE_ID": "lease-1",
            "MODEL_S3_URI": "s3://m/k", "MODEL_SHA256": hashlib.sha256(MODEL).hexdigest(), "TINKER_SECRET_ID": "tinker",
            "REPORT_BUCKET": "bucket", "SCORER_DIR": "/scorer", "SCORER_PYTHON": "/python",
        }
        self.fake = Fake()

    def run_job(self, mode="good", **settings):
        self.env["MODE"] = mode
        out = io.StringIO()
        quick = {"retry_seconds": 0, "poll_seconds": 0, "check_seconds": 30, **settings}
        with contextlib.redirect_stdout(out):
            outcome = pr.Job(self.work, self.env, aws=self.fake, site=self.fake, settings=quick).run()
        self.assertNotIn("secret-app", out.getvalue().lower())
        self.assertEqual(list(self.work.iterdir()), [], "nothing survives the job")
        return outcome

    def scans(self):
        return [json.loads(line) for line in self.log.read_text().splitlines()] if self.log.exists() else []

    def test_writes_the_report_and_says_what_was_scored(self):
        self.assertEqual(self.run_job(), "done")
        self.assertEqual(list(self.fake.staged), ["reports/private/lease-1.json"])
        self.assertEqual(self.fake.did("complete"), [{"scoredPrs": 41}] * 2)
        self.assertEqual(self.fake.did("fail"), [])
        (scan,) = self.scans()
        self.assertEqual(scan["consent"], CONSENT)
        self.assertEqual(scan["args"][:2], ["report-scored", "Acme/Secret-App"])

    def test_git_and_gh_get_the_token_from_a_file_and_nothing_else_does(self):
        self.run_job()
        (scan,) = self.scans()
        self.assertEqual(scan["gh"], "ghs_1")
        self.assertIn("username=x-access-token\npassword=ghs_1", scan["git"])
        self.assertNotIn("ghs_", json.dumps([scan["env"], scan["args"]]))

    def test_a_replaced_token_is_used_at_once(self):
        job = pr.Job(self.work, self.env, aws=self.fake, site=self.fake)
        env = {**self.env, **job._github()}
        job._save_token()
        self.assertEqual(subprocess.run(["gh"], env=env, capture_output=True, text=True, check=True).stdout.strip(), "ghs_2")
        self.assertEqual(job.token.stat().st_mode & 0o777, 0o600)

    def test_withdrawn_consent_kills_the_scan_and_stages_nothing(self):
        self.fake.refuse["renew"] = "consent_withdrawn"
        self.assertEqual(self.run_job("slow", check_seconds=0.2), "consent_withdrawn")
        self.assertEqual(self.fake.staged, {})
        self.assertEqual(self.fake.did("fail"), [], "the site already ended it")

    def test_consent_is_checked_once_more_before_the_report_leaves(self):
        self.fake.refuse["renew"] = "consent_withdrawn"
        self.assertEqual(self.run_job(), "consent_withdrawn")
        self.assertEqual(self.fake.staged, {})

    def test_a_refused_start_collects_nothing(self):
        for reason in ("consent_withdrawn", "payment_required", "lost"):
            self.fake.refuse["start"] = reason
            self.assertEqual(self.run_job(), reason)
        self.assertEqual((self.scans(), self.fake.did("token")), ([], []))

    def test_a_failed_step_is_tried_again(self):
        logged = []
        with unittest.mock.patch.object(pr, "log", lambda event, **facts: logged.append((event, facts))):
            self.assertEqual(self.run_job("flaky"), "done")
        self.assertIn(("private_report_step_failed", {"attempt": 1, "step": "ci", "refused_by_github": True}), logged)

    def test_a_refusal_another_step_got_past_is_not_blamed(self):
        self.env["REFUSED_LOG"] = "evidence.log"
        logged = []
        with unittest.mock.patch.object(pr, "log", lambda event, **facts: logged.append((event, facts))):
            self.assertEqual(self.run_job("flaky"), "done")
        self.assertIn(("private_report_step_failed", {"attempt": 1, "step": "ci", "refused_by_github": False}), logged)
        self.assertEqual(len(self.scans()), 2)

    def test_no_report_goes_out_without_scores(self):
        for mode, reason, scans in (("broken", "scan_failed", 3), ("refused", "scan_failed", 1), ("cap", "scan_failed", 1),
                                    ("other", "scan_failed", 1), ("empty", "too_small", 1)):
            with self.subTest(mode):
                self.log.unlink(missing_ok=True)
                self.fake = Fake()
                self.assertEqual(self.run_job(mode), reason)
                self.assertEqual((len(self.scans()), self.fake.staged), (scans, {}))
                self.assertEqual(self.fake.did("fail"), [{"reason": reason}])

    def test_a_site_that_is_down_for_a_moment_is_asked_again(self):
        self.fake.down = 3
        self.assertEqual(self.run_job(), "done")

    def test_a_report_that_is_never_stored_fails(self):
        self.fake.stored_after = 10**6
        self.assertEqual(self.run_job(publish_minutes=0), "scan_failed")

    def test_another_model_file_is_refused_before_the_repository_is_known(self):
        self.env["MODEL_SHA256"] = "0" * 64
        self.assertEqual(self.run_job(), "scan_failed")
        self.assertEqual(self.fake.did("start"), [])


if __name__ == "__main__":
    unittest.main()
