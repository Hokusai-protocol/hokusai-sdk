"""Tests for scan-queue.py. Run: python3 -m unittest discover -s scripts/corpus -p '*_test.py'"""

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import tempfile
import threading
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("scan_queue", HERE / "scan-queue.py")
sq = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sq)

JULY = datetime(2026, 10, 1, tzinfo=timezone.utc)  # the first window is closed, August is not


def github(**changes):
    """Return a stand-in for GitHub: each name has an id, unless a change says otherwise."""
    def lookup(repo):
        row = {"id": sum(map(ord, repo.lower())) * 1000 + len(repo), "repo": repo, "public": True, "fork": False, "archived": False, "issues": True}
        return None if changes.get(repo, 1) is None else {**row, **changes.get(repo, {})}
    return lookup


class QueueTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name) / "queue"
        self.queue = sq.Queue.create(self.root)

    def scan_all(self, at=JULY):
        while task := self.queue.take(at):
            _, entry, window = task
            self.queue.finish(entry, window, sq.DONE, corpus=f'/c/{entry["repo"]}/{sq.key_of(window)}', prs=600, reworked_30d=9)

    def test_sides_are_drawn_once_and_kept(self):
        for i in range(400):
            self.queue.add(f"org/repo-{i}", "agent_signals", github(**{f"org/repo-{i}": {"id": i}}))
        before = {e["id"]: e["role"] for e in self.queue.repos}
        held = sum(role == sq.HELD_OUT for role in before.values())
        self.assertTrue(70 < held < 130, held)
        self.queue.state["config"]["held_out_share"] = 0.9
        self.queue.save()
        again = sq.Queue(self.root)
        self.assertEqual(again.add("org/repo-3", "agent_signals", github()), "known")
        self.assertEqual({e["id"]: e["role"] for e in again.repos}, before)

    def test_a_renamed_repository_is_not_taken_twice(self):
        self.queue.import_known("old/name", sq.HELD_OUT, "/c", github(**{"old/name": {"id": 7}}))
        found = github(**{"new/name": {"id": 7}})
        self.assertEqual(self.queue.add("new/name", "agent_signals", found), "known")
        with self.assertRaises(ValueError):
            self.queue.import_known("new/name", sq.TRAINING, None, found)

    def test_held_out_and_excluded_repositories_never_export_as_training(self):
        self.queue.import_known("held/out", sq.HELD_OUT, "/c", github())
        self.queue.import_known("never/scan", sq.EXCLUDED, None, github())
        for i in range(60):
            self.queue.add(f"org/repo-{i}", "agent_signals", github(**{f"org/repo-{i}": {"id": i}}))
        self.scan_all()
        training = {row["repo"] for row in self.queue.finished(sq.TRAINING)}
        held = {row["repo"] for row in self.queue.finished(sq.HELD_OUT)}
        self.assertFalse(training & held)
        self.assertEqual(len(training | held), 61)
        self.assertIn("held/out", held)
        self.assertNotIn("never/scan", training | held)
        with self.assertRaises(ValueError):
            self.queue.finished(sq.EXCLUDED)

    def test_private_forked_archived_and_missing_repositories_are_refused(self):
        found = github(**{"a/p": {"public": False}, "a/f": {"fork": True}, "a/r": {"archived": True}, "a/gone": None})
        for repo in ("a/p", "a/f", "a/r"):
            self.assertEqual(self.queue.add(repo, "agent_signals", found), "not_public_active")
        self.assertEqual(self.queue.add("a/gone", "agent_signals", found), "gone")
        self.assertEqual(self.queue.repos, [])

    def test_new_repositories_come_before_later_months(self):
        self.queue.import_known("old/repo", sq.TRAINING, "/c", github())
        self.queue.add("new/repo", "agent_signals", github())
        at = datetime(2026, 12, 1, tzinfo=timezone.utc)
        taken = []
        while task := self.queue.take(at):
            _, entry, window = task
            taken.append((entry["repo"], window["merged_from"], window["as_of"]))
            self.queue.finish(entry, window, sq.DONE, corpus="/c", prs=1, reworked_30d=0)
        self.assertEqual(taken, [
            ("new/repo", "2026-04-01", "2026-10-01"),
            ("old/repo", "2026-08-01", "2026-11-01"), ("new/repo", "2026-08-01", "2026-11-01"),
            ("old/repo", "2026-09-01", "2026-12-01"), ("new/repo", "2026-09-01", "2026-12-01"),
        ])

    def test_months_wait_for_their_cutoff(self):
        self.assertEqual(list(sq.months("2026-08-01", 61, date(2026, 10, 31))), [])
        self.assertEqual([w["as_of"] for w in sq.months("2026-11-01", 61, date(2027, 3, 3))], ["2027-01-31", "2027-03-03"])

    def test_a_failing_repository_waits_then_is_skipped(self):
        self.queue.add("bad/repo", "agent_signals", github())
        self.queue.add("good/repo", "agent_signals", github())
        at = sq.now()
        for attempt in range(3):
            number, entry, window = self.queue.take(at)
            self.assertEqual(number, 0)
            status = self.queue.finish(entry, window, sq.FAILED)
            self.assertEqual(self.queue.take(sq.now())[0] if attempt == 0 else None, 1 if attempt == 0 else None)
            at = sq.now() + timedelta(hours=10)
        self.assertEqual(status, sq.FAILED)
        self.assertNotEqual((self.queue.take(at) or [None])[0], 0)

    def test_a_restart_puts_running_work_back(self):
        self.queue.add("a/b", "agent_signals", github())
        self.queue.take(JULY)
        again = sq.Queue(self.root)
        self.assertIsNone(again.take(JULY))
        again.recover()
        self.assertEqual(again.take(JULY)[1]["repo"], "a/b")
        self.assertEqual(again.repos[0]["attempts"], 0)

    def test_every_prefix_of_a_roster_keeps_the_mix(self):
        rows = [{"repo": f"a/{i}", "selection": "agent_signals"} for i in range(30)] + [{"repo": f"o/{i}", "selection": "ordinary_traffic"} for i in range(10)]
        calls = []
        self.queue.add = lambda repo, _: calls.append(repo)
        sq.add_roster(self.queue, rows)
        self.assertEqual(len(calls), 40)
        self.assertEqual(sum(c.startswith("o/") for c in calls[:20]), 5)

    def test_the_report_holds_counts_only(self):
        self.queue.import_known("secret/held", sq.HELD_OUT, "/c", github())
        self.queue.add("some/repo", "agent_signals", github())
        self.scan_all()
        report = self.queue.report()
        self.assertTrue(all(isinstance(v, (int, float)) for v in report.values()))
        self.assertEqual((report["repos_scanned"], report["prs"], report["reworked_prs"]), (1, 600, 9))
        later = self.queue.report(sq.now() + timedelta(hours=25))
        self.assertGreaterEqual(later["hours_since_last_finish"], 25)
        self.assertEqual(later["repos_scanned_24h"], 0)


FAKE_NODE = """#!/usr/bin/env python3
import json, os, pathlib, sys, time
a = sys.argv[1:]
plan = json.load(open(a[a.index("--manifest") + 1]))
repo = plan["repos"][0]["repo"]
d = pathlib.Path(a[a.index("--cache-dir") + 1]) / repo.replace("/", "__")
d.mkdir(parents=True, exist_ok=True)
(d / "enumeration.json").write_text(json.dumps({"prs": 100 if repo == "a/small" else 900}))
"""
FAKE_PILOT = """
import json, pathlib, sys, time
a = sys.argv[1:]
work = pathlib.Path(a[a.index("--work-dir") + 1])
repo = json.load(open(a[a.index("--manifest") + 1]))["repos"][0]["repo"]
if repo == "a/broken": sys.exit(1)
if repo == "a/slow" and not (work / "seen").exists():
    (work / "seen").touch(); time.sleep(60)
(work / "args.json").write_text(json.dumps(a))
(work / "corpus" / repo.replace("/", "__")).mkdir(parents=True, exist_ok=True)
(work / "corpus" / repo.replace("/", "__") / "corrective.cr-0.2.0.summary.json").write_text(json.dumps({"corrective_by_horizon": {"30": {"rows": 900, "true": 20}}}))
"""


class RunnerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        base = Path(folder.name)
        sdk = base / "sdk"
        (sdk / "scripts/corpus").mkdir(parents=True)
        (sdk / "scripts/corpus/run-pilot.py").write_text(FAKE_PILOT)
        for command in (["init", "-q"], ["add", "."], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]):
            subprocess.run(["git", "-C", str(sdk), *command], check=True)
        (base / "bin").mkdir()
        node = base / "bin/node"
        node.write_text(FAKE_NODE)
        node.chmod(0o755)
        path = os.environ["PATH"]
        os.environ["PATH"] = f"{base}/bin:{path}"
        self.addCleanup(os.environ.__setitem__, "PATH", path)
        # A month's cutoff this late keeps the run to the first window.
        self.queue = sq.Queue.create(base / "queue", {"min_free_gb": 0, "cutoff_days": 100000})
        self.runner = sq.Runner(self.queue, sdk)
        self.out = io.StringIO()

    def loop(self):
        with contextlib.redirect_stdout(self.out):
            self.runner.loop(once=True, poll=1)

    def test_one_pass_scans_rejects_and_retries(self):
        for repo in ("a/fine", "a/small", "a/broken"):
            self.queue.add(repo, "agent_signals", github())
        self.loop()
        fine, small, broken = self.queue.repos
        self.assertEqual((fine["status"], small["status"], broken["status"]), (sq.DONE, sq.REJECTED, sq.QUEUED))
        self.assertEqual(broken["attempts"], 1)
        scan = fine["scans"]["2026-04-01_2026-08-01"]
        self.assertEqual((scan["prs"], scan["reworked_30d"]), (900, 20))
        self.assertFalse((self.queue.root / "scans/2026-04-01_2026-08-01/a__small").exists())
        for name in ("fine", "small", "broken"):
            self.assertNotIn(name, self.out.getvalue())

    def test_a_stop_ends_the_scan_and_a_restart_finishes_it(self):
        self.queue.add("a/slow", "agent_signals", github())
        thread = threading.Thread(target=self.loop)
        thread.start()
        seen = self.queue.root / "scans/2026-04-01_2026-08-01/a__slow/seen"
        deadline = time.time() + 20
        while not seen.exists() and time.time() < deadline:
            time.sleep(0.05)
        self.runner.stop()
        thread.join(20)
        self.assertFalse(thread.is_alive())
        self.assertEqual(self.queue.repos[0]["status"], sq.RUNNING)
        self.runner.stopping.clear()
        self.loop()
        self.assertEqual((self.queue.repos[0]["status"], self.queue.repos[0]["attempts"]), (sq.DONE, 0))

    def test_another_sdk_version_starts_an_unfinished_scan_again(self):
        self.queue.add("a/fine", "agent_signals", github())
        entry, window = self.queue.repos[0], self.queue.config["window"]
        work, _, _ = self.runner.prepare(entry, window)
        (work / "partial").touch()
        self.runner.prepare(entry, window)
        self.assertTrue((work / "partial").exists())
        self.runner.commit = "0" * 40
        self.runner.prepare(entry, window)
        self.assertFalse((work / "partial").exists())

    def test_a_later_month_reuses_the_newest_earlier_scan(self):
        self.queue.import_known("a/fine", sq.TRAINING, "/imported", github())
        entry = self.queue.repos[0]
        entry["scans"]["2026-08-01_2026-09-01"] = {"status": sq.DONE, "corpus": "/august"}
        window = {"merged_from": "2026-09-01", "merged_until": "2026-10-01", "as_of": "2026-12-01"}
        self.assertEqual(self.runner.scan(entry, window)[0], sq.DONE)
        args = json.loads((self.queue.root / "scans/2026-09-01_2026-10-01/a__fine/args.json").read_text())
        self.assertEqual([args[i + 1] for i, a in enumerate(args) if a == "--archive"], ["/august", "/imported"])


if __name__ == "__main__":
    unittest.main()
