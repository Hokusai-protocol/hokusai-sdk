"""Tests for site_requests.py. Run: python3 -m unittest discover -s scripts/corpus -p '*_test.py'"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import site_requests as sr  # noqa: E402

spec = importlib.util.spec_from_file_location("scan_queue", HERE / "scan-queue.py")
sq = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sq)

MODEL = b'{"format": "test"}'
# Stands in for hokusai-scan. The repository's name decides what happens.
FAKE_NODE = """#!/usr/bin/env python3
import json, os, pathlib, sys, time
a = sys.argv[3:]
command, repo = a[0], a[1]
out = pathlib.Path(a[a.index("--out") + 1])
name = repo.split("/")[1]
calls = pathlib.Path(os.environ["CALLS"])
with calls.open("a") as f:
    f.write(json.dumps({"command": command, "repo": repo, "args": a, "key": os.environ.get("TINKER_API_KEY"), "tmp": os.environ["TMPDIR"],
                        "cached": (out / "score-cache/x.jsonl").exists(), "sides": json.load(open(os.environ["QUEUE"]))["repos"]}) + "\\n")
seen = sum(json.loads(l)["repo"] == repo for l in calls.read_text().splitlines())
def report(path, prs=400):
    path.write_text(json.dumps({"schema_version": "arbiter_report/v2", "repo": {"owner": repo.split("/")[0], "name": name}, "prs": [0] * prs}))
if command == "report":
    report(out); sys.exit(0)
if name == "trained":
    print("error: in_training_or_holdout: no", file=sys.stderr); sys.exit(2)
if name == "badinput": sys.exit(2)
(out / "score-cache").mkdir(exist_ok=True); (out / "score-cache/x.jsonl").write_text("{}")
if name == "slow" and seen == 1: time.sleep(60)
if name == "broken" or (name == "flaky" and seen == 1): sys.exit(3)
(out / "scored-report-state.json").write_text(json.dumps({"scoring": {"spent_usd": 5.2}}))
if name == "costly": sys.exit(4)
report(out / "report.json", 10 if name == "thin" else 400)
"""


class FakeSite:
    """The site's queue: hands out the given repositories, and publishes what is staged."""

    def __init__(self, repos):
        self.waiting, self.calls, self.lost, self.staged, self.down = list(repos), [], set(), {}, False

    def call(self, action, **fields):
        if self.down:
            raise OSError
        self.calls.append((action, fields))
        if action == "claim":
            if not self.waiting:
                return 200, {"job": None}
            repo = self.waiting.pop(0)
            owner, name = repo.split("/")
            return 200, {"job": {"leaseId": f"lease-{name}", "githubId": str(ident(repo)), "githubOrg": owner, "githubRepo": name}}
        if fields["leaseId"] in self.lost:
            return 409, {"error": "lost"}
        if action == "complete" and f'reports/requests/{fields["leaseId"]}.json' not in self.staged:
            return 409, {"error": "not_published"}
        return 200, {"ok": True}

    def ends(self):
        return [(a, f.get("reason")) for a, f in self.calls if a in ("complete", "fail")]


class FakeAws:
    def __init__(self, site):
        self.site = site

    def secret(self, name):
        return f"value of {name}"

    def fetch(self, _):
        return MODEL

    def put(self, bucket, key, body):
        self.site.staged[key] = json.loads(body)


def ident(repo):
    return sum(map(ord, repo)) * 1000 + len(repo)


def record(repo):
    return {"id": ident(repo), "repo": repo, "public": True, "fork": False, "archived": False, "issues": True}


class RequestsTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name).resolve()
        sdk = self.base / "sdk"
        sdk.mkdir()
        for command in (["init", "-q"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "x"]):
            subprocess.run(["git", "-C", str(sdk), *command], check=True)
        (self.base / "bin").mkdir()
        node = self.base / "bin/node"
        node.write_text(FAKE_NODE)
        node.chmod(0o755)
        self.queue = sq.Queue.create(self.base / "queue", {"min_free_gb": 0, "cutoff_days": 100000, "jobs": 1})
        for name, value in {"PATH": f'{self.base}/bin:{os.environ["PATH"]}', "CALLS": f"{self.base}/calls", "QUEUE": str(self.queue.path)}.items():
            old = os.environ.get(name)
            os.environ[name] = value
            self.addCleanup(lambda name=name, old=old: os.environ.pop(name) if old is None else os.environ.__setitem__(name, old))
        self.sdk, self.out = sdk, io.StringIO()
        self.sizes, self.counts, self.mentions = {}, {}, lambda: True

    def start(self, *repos, site=None, **settings):
        self.site = site or FakeSite(repos)
        self.runner = sq.Runner(self.queue, self.sdk, connect=lambda runner, log: sr.Requests(
            runner, {"REPORT_BUCKET": "b", "TINKER_SECRET_ID": "tinker", "SCORER_DIR": "/s", "SCORER_PYTHON": "/p", "MODEL_S3_URI": "s3://m/m.json",
                     "MODEL_SHA256": hashlib.sha256(MODEL).hexdigest()}, log, aws=FakeAws(self.site), site=self.site,
            lookup=lambda repo: {"id": ident(repo), "public": "private" not in repo, "size_kb": self.sizes.get(repo, 1)},
            count=lambda repo, *_: self.counts.get(repo, 500), mentions=lambda: self.mentions(), add_lookup=record,
            settings={"retry_minutes": 0, "publish_minutes": 0, **settings}))
        # The corpus side is recorded, not run.
        self.corpus = []
        def scan(entry, window):
            self.corpus.append((entry["repo"], len(self.calls())))
            return sq.REJECTED, {"prs": 0}
        self.runner.scan = scan

    def loop(self):
        with contextlib.redirect_stdout(self.out):
            self.runner.loop(once=True, poll=0.05)

    def calls(self):
        path = self.base / "calls"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def spent(self):
        return [usd for day in json.loads((self.queue.root / "requests/spend.json").read_text()).values() for usd in day.values()]

    def left(self, repo):
        return sorted(p.name for p in (self.queue.root / "requests" / str(ident(repo))).iterdir())

    def test_requested_repositories_run_before_the_corpus_queue(self):
        self.queue.add("corpus/one", "agent_signals", record)
        self.start("a/first", "a/second")
        self.loop()
        self.assertEqual([c["repo"] for c in self.calls()], ["a/first", "a/second"])
        self.assertEqual(self.corpus[0], ("corpus/one", 2))
        self.assertEqual(self.site.ends(), [("complete", None), ("complete", None)])
        self.assertEqual(len(self.site.staged["reports/requests/lease-first.json"]["prs"]), 400)
        self.assertEqual(self.spent(), [5.2, 5.2])

    def test_a_side_is_drawn_before_anything_is_collected(self):
        self.start("a/first")
        self.loop()
        entry = self.calls()[0]["sides"][0]
        self.assertEqual((entry["repo"], entry["selection"]), ("a/first", "user_request"))
        self.assertEqual(entry["role"], sq.role_for(self.queue.state["salt"], ident("a/first"), 0.25))

    def test_a_known_repository_keeps_its_side(self):
        self.queue.import_known("a/first", sq.HELD_OUT, None, record)
        self.start("a/first")
        self.loop()
        self.assertEqual([(e["repo"], e["role"]) for e in self.queue.repos], [("a/first", sq.HELD_OUT)])

    def test_scoring_gets_the_key_the_cap_and_a_folder_on_the_data_disk(self):
        self.start("a/first")
        self.loop()
        call = self.calls()[0]
        self.assertEqual((call["key"], call["args"][call["args"].index("--cap-usd") + 1]), ("value of tinker", "6.0"))
        self.assertTrue(call["tmp"].startswith(str(self.queue.root)))

    def test_what_the_model_may_not_score_is_published_without_scores(self):
        self.start("a/trained", "a/costly")
        self.loop()
        self.assertEqual([(c["command"], c["key"]) for c in self.calls()],
                         [("report-scored", "value of tinker"), ("report", None), ("report-scored", "value of tinker"), ("report", None)])
        self.assertEqual([a for a, _ in self.site.ends()], ["complete", "complete"])
        self.assertEqual(self.spent(), [0.0, 5.2])

    def test_each_failure_has_a_reason_and_the_queue_goes_on(self):
        self.sizes["a/huge"], self.counts["a/few"] = 11_000_000, 299
        self.start("a/huge", "a/few", "a/private", "a/broken", "a/badinput", "a/thin", "a/fine")
        self.loop()
        self.assertEqual(self.site.ends(), [("fail", "too_large"), ("fail", "too_small"), ("fail", "not_public"), ("fail", "scan_failed"),
                                            ("fail", "scan_failed"), ("fail", "too_small"), ("complete", None)])
        self.assertEqual(sum(c["repo"] == "a/broken" for c in self.calls()), 3)
        # broken bought readings nobody counted, so its whole cap stays counted
        self.assertEqual(self.spent(), [0.0, 0.0, 0.0, 6.0, 0.0, 5.2, 5.2])

    def test_a_failed_step_is_tried_again(self):
        self.start("a/flaky")
        self.loop()
        self.assertEqual(self.site.ends(), [("complete", None)])
        self.assertEqual(len(self.calls()), 2)

    def test_a_report_that_is_never_published_fails(self):
        self.start("a/first")
        self.site.staged = type("Nowhere", (dict,), {"__setitem__": lambda *_: None})()
        self.loop()
        self.assertEqual(self.site.ends(), [("complete", None), ("fail", "scan_failed")])

    def test_the_daily_limit_leaves_repositories_in_the_queue(self):
        self.start("a/first", "a/second", "a/third", daily_usd=12.0)
        self.loop()
        # 5.2 + 6 fits under 12; 10.4 + 6 does not
        self.assertEqual(self.site.waiting, ["a/third"])
        self.assertIn("requests_daily_limit", self.out.getvalue())

    def test_text_is_deleted_and_paid_readings_are_kept_for_next_time(self):
        self.start("a/broken", "a/broken")
        self.loop()
        self.assertEqual(self.left("a/broken"), ["score-cache"])
        self.assertEqual([c["cached"] for c in self.calls()], [False, True, True, True, True, True])

    def test_a_site_that_is_down_does_not_stop_the_corpus_queue(self):
        self.queue.add("corpus/one", "agent_signals", record)
        self.start("a/first")
        self.site.down = True
        self.loop()
        self.assertEqual([repo for repo, _ in self.corpus], ["corpus/one"])

    def test_nothing_is_claimed_while_the_token_cannot_see_mentions(self):
        def no_answer():
            raise RuntimeError
        for mentions, event in ((lambda: False, "requests_token_cannot_see_mentions"), (no_answer, "requests_token_unchecked")):
            with self.subTest(event):
                self.queue.add(f"corpus/{event}", "agent_signals", record)
                self.mentions = mentions
                self.start("a/first")
                self.loop()
                self.assertEqual((self.site.calls, self.site.waiting, self.calls()), ([], ["a/first"], []))
                self.assertEqual([repo for repo, _ in self.corpus], [f"corpus/{event}"])
                self.assertEqual(self.out.getvalue().count(event), 1)

    def test_requests_go_on_once_the_token_passes_and_it_is_not_checked_again(self):
        answers = [False, True]
        self.mentions = lambda: answers.pop(0)
        self.start("a/first", "a/second", token_check_minutes=0)
        self.loop()
        self.assertEqual(self.site.waiting, ["a/first", "a/second"])
        self.loop()
        self.assertEqual((self.site.waiting, answers), ([], []))

    def test_the_mention_check_reads_githubs_answer(self):
        gh = self.base / "bin/gh"
        def pull(nodes):
            return json.dumps({"data": {"repository": {"pullRequest": {"timelineItems": {"nodes": nodes}}}}})
        for body, code, seen in ((pull([{"__typename": "CrossReferencedEvent"}]), 0, True), (pull([]), 0, False), ("{}", 1, None)):
            gh.write_text(f"#!/bin/sh\necho '{body}'\nexit {code}\n")
            gh.chmod(0o755)
            if seen is None:
                self.assertRaises(RuntimeError, sr.sees_mentions)
            else:
                self.assertIs(sr.sees_mentions(), seen)

    def test_logs_never_name_a_repository(self):
        self.start("a/trained", "a/broken", "a/fine")
        self.loop()
        for name in ("trained", "broken", "fine"):
            self.assertNotIn(name, self.out.getvalue())

    def run_until_slow(self):
        thread = threading.Thread(target=self.loop)
        thread.start()
        deadline = time.time() + 20
        while not list(self.queue.root.glob("requests/*/out/score-cache/x.jsonl")) and time.time() < deadline:
            time.sleep(0.05)
        return thread

    def test_a_restart_goes_on_with_the_same_claim(self):
        self.start("a/slow")
        thread = self.run_until_slow()
        self.runner.stop()
        thread.join(20)
        self.assertFalse(thread.is_alive())
        self.assertEqual(self.site.ends(), [])
        as_of = self.calls()[0]["args"][self.calls()[0]["args"].index("--as-of") + 1]
        before = len(self.site.calls)
        self.start(site=self.site)
        self.loop()
        self.assertEqual(self.site.ends(), [("complete", None)])
        self.assertEqual([a for a, _ in self.site.calls[before:]][:2], ["renew", "complete"])
        self.assertIn(as_of, self.calls()[1]["args"])
        self.assertEqual(self.spent(), [5.2])

    def test_a_lost_claim_ends_the_work_quietly(self):
        self.start("a/slow", renew_minutes=0.01)
        thread = self.run_until_slow()
        self.site.lost.add("lease-slow")
        thread.join(30)
        self.assertFalse(thread.is_alive())
        self.assertEqual(self.site.ends(), [])
        self.assertIn('"outcome": "lost"', self.out.getvalue())

    def test_a_server_without_the_settings_only_builds_the_corpus(self):
        self.assertIsNone(sr.Requests.from_env(None, None, {"REQUESTS_URL": "https://example.test"}))

    def test_another_model_file_is_refused(self):
        self.start()
        with self.assertRaises(RuntimeError):
            sr.Requests(self.runner, {"MODEL_S3_URI": "s3://m/m.json", "MODEL_SHA256": "0" * 64}, None, aws=FakeAws(None), site=self.site)


if __name__ == "__main__":
    unittest.main()
