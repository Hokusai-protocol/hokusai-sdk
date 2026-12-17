#!/usr/bin/env python3
"""Run a pinned corpus pilot in a private, resumable local workspace."""

import argparse
import fcntl
import gzip
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SDK = Path(__file__).resolve().parents[2]
HORIZONS = [14, 30, 60]
TARGET = "cr-0.2.0"
CAPTURES = ("ci", "evidence", "timeline")
BATCH_SIZE = 25
RUNNABLE = {"kept", "pending_exception", "unmeasured"}


def read(path):
    return json.loads(path.read_bytes())


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def write(path, value):
    pending = path.with_suffix(path.suffix + ".partial")
    pending.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")
    pending.replace(path)


def clone_copy(src, dest):
    if not src.is_dir():
        return
    pending = dest.with_name(dest.name + ".partial")
    if pending.exists():
        pending = dest.with_name(dest.name + f".partial-{time.monotonic_ns()}")
    try:
        # Copy-on-write on both systems, so a later window does not double the disk.
        flags = ["-cR"] if sys.platform == "darwin" else ["-R", "--reflink=auto"]
        subprocess.run(["cp", *flags, str(src), str(pending)], check=True, stderr=subprocess.DEVNULL)
    except subprocess.CalledProcessError:
        shutil.copytree(src, pending, dirs_exist_ok=True)
    pending.replace(dest)


def records(path):
    with path.open() as f:
        return {row["pr_number"]: row for row in map(json.loads, f)}


def seed_captures(repo_dir, source, ci_from):
    if not source or not (source / "prs.jsonl").is_file():
        return {}
    current = records(repo_dir / "prs.jsonl")
    archived = records(source / "prs.jsonl")
    def identity(row):
        return (*(row[field] for field in ("repo", "base_sha", "merge_sha", "head_sha", "merged_at")), row.get("landed_sha") or row["merge_sha"])

    matching = {n for n, row in current.items() if n in archived and identity(row) == identity(archived[n])}
    result = {}
    for kind in CAPTURES:
        found = {}
        for capture in sorted((source / "feature-evidence" / kind).glob("*.json.gz")):
            with gzip.open(capture, "rt") as f:
                batch = json.load(f)
            for item in batch["items"]:
                if item["pr_number"] not in matching or item["error"] is not None:
                    continue
                if kind == "evidence" and not all((item["value"] or {}).get("history_complete", {}).get(k) is True for k in ("title", "body")):
                    continue
                if kind == "timeline" and item["value"] is None:
                    continue
                found[item["pr_number"]] = (batch["captured_at"], item)
        pending = sorted(n for n, row in current.items() if kind != "ci" or row["merged_at"] >= ci_from)
        output = repo_dir / "feature-evidence" / kind
        count = 0
        for i in range(0, len(pending), BATCH_SIZE):
            batch = pending[i:i + BATCH_SIZE]
            path = output / f"{batch[0]}-{batch[-1]}.json.gz"
            available = [found[n] for n in batch if n in found]
            if path.exists() or not available or (kind != "ci" and len(available) != len(batch)):
                continue
            output.mkdir(parents=True, exist_ok=True)
            buffer = json.dumps({"captured_at": min(value[0] for value in available), "items": [value[1] for value in available]})
            tmp = path.with_suffix(".partial")
            tmp.write_bytes(gzip.compress(buffer.encode(), mtime=0))
            tmp.replace(path)
            count += len(available)
        result[kind] = count
    return result


def artifacts(stage, repo_dir):
    outputs = {
        "enumerate": ["enumeration.json", "prs.jsonl", "repo.git/HEAD"],
        "backfill": ["repo.git/HEAD"],
        "extract": ["features.jsonl.gz", "features.summary.json"],
        "s2": ["s2.jsonl.gz", "s2.summary.json"],
        "repair": ["corrective.jsonl.gz", "corrective.summary.json", "repair_pairs.jsonl.gz"],
        "target": ["corrective.cr-0.2.0.jsonl.gz", "corrective.cr-0.2.0.summary.json"],
    }
    if stage in CAPTURES:
        captures = sorted(repo_dir.glob(f"feature-evidence/{stage}/*.json.gz"))
        return captures + ([repo_dir / "ci.summary.json"] if stage == "ci" else [])
    return [repo_dir / file for file in outputs.get(stage, [])]


def qualified_enumeration(repo_dir, proof):
    hashes = {str(path.relative_to(repo_dir)): digest(path) for path in artifacts("enumerate", repo_dir)}
    tip = subprocess.run(
        ["git", "-C", str(repo_dir / "repo.git"), "rev-parse", "--verify", f'refs/heads/{proof["branch"]}'],
        capture_output=True, text=True, check=False,
    )
    if (tip.returncode or tip.stdout.strip() != proof["git_tip"] or
            hashes["enumeration.json"] != proof["enumeration_sha256"] or hashes["prs.jsonl"] != proof["prs_sha256"]):
        raise ValueError(f'{proof["repo"]} enumeration differs from the qualification receipt')
    return hashes


def run_repo(entry, plan, args, cache, jobs, wrapper, key):
    repo = entry["repo"]
    if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo):
        raise ValueError("Invalid repository name")
    slug = repo.replace("/", "__")
    repo_dir = cache / slug
    job = jobs / slug
    job.mkdir(parents=True, exist_ok=True)
    repo_dir.mkdir(parents=True, exist_ok=True)
    if args.qualification is not None:
        hashes = qualified_enumeration(repo_dir, args.qualification[repo])
        checkpoint = job / "enumerate.json"
        if not checkpoint.exists():
            write(checkpoint, {"run_key": key, "exit": 0, "seconds": 0, "artifacts": hashes,
                               "source": "qualification"})
        elif read(checkpoint).get("artifacts") != hashes:
            raise ValueError(f"{repo} enumeration checkpoint differs from the qualification receipt")
    source = next((root / slug for root in args.archive if (root / slug / "repo.git/HEAD").exists()), None)
    if source and not (repo_dir / "repo.git").exists():
        clone_copy(source / "repo.git", repo_dir / "repo.git")
    if source and not (repo_dir / "graphql").exists():
        clone_copy(source / "graphql", repo_dir / "graphql")

    ci_from = plan["window"]["merged_from"] + "T00:00:00Z"
    as_of = plan["as_of"]
    archive = ["--archive-cache-dir", str(source.parent)] if source else []
    stages = [
        ("enumerate", ["corpus-enumerate"]),
        ("backfill", ["corpus-backfill"]),
        ("seed", None),
        ("ci", ["corpus-features", "--step", "ci", "--ci-capture-from", ci_from, "--out", str(job / "ci-manifest.json")]),
        ("evidence", ["corpus-features", "--step", "evidence"]),
        ("timeline", ["corpus-features", "--step", "timeline"]),
        ("extract", ["corpus-features", "--step", "extract", "--ci-capture-from", ci_from]),
        ("s2", ["corpus-label", "--as-of", as_of, "--out", str(job / "s2-manifest.json"), *archive]),
        ("repair", ["corpus-corrective", "--as-of", as_of, "--out", str(job / "repair-manifest.json"), *archive]),
        ("target", ["corpus-corrective-derive", "--definition", TARGET]),
    ]
    dirty = False
    ci_receipt = job / "ci.json"
    for stage, command in stages:
        receipt_path = job / f"{stage}.json"
        prior = read(receipt_path) if receipt_path.exists() else {}
        if prior and prior.get("run_key") != key:
            raise RuntimeError("Checkpoint belongs to different pinned inputs")
        # A deferred CI stage can resume independently. Refresh features to
        # reflect new CI captures while preserving independent S2 outcomes.
        retry_ci = stage == "ci" and args.retry_ci and prior.get("deferred")
        retried_ci_extract = (
            stage == "extract" and args.retry_ci and receipt_path.exists() and
            ci_receipt.exists() and ci_receipt.stat().st_mtime_ns > receipt_path.stat().st_mtime_ns
        )
        paths = artifacts(stage, repo_dir)
        valid = all(p.is_file() for p in paths) and prior.get("artifacts") == {str(p.relative_to(repo_dir)): digest(p) for p in paths}
        if not dirty and not retry_ci and not retried_ci_extract and prior.get("exit") == 0 and valid:
            print(repo, stage, "checkpoint", flush=True)
            continue
        if stage != "ci" and not retried_ci_extract:
            dirty = True
        started = time.monotonic()
        details = {}
        call_file = job / f"{stage}.calls"
        if command is None:
            details["seeded"] = seed_captures(repo_dir, source, ci_from)
            code = 0
        else:
            env = {**os.environ, "PATH": str(wrapper) + os.pathsep + os.environ["PATH"],
                   "PILOT_GH": args.gh, "PILOT_CALLS": str(call_file), "GIT_TERMINAL_PROMPT": "0"}
            cmd = ["node", f"--max-old-space-size={args.heap_mb}", str(args.cli), *command,
                   "--manifest", str(args.manifest), "--cache-dir", str(cache), "--repo", repo]
            with (job / f"{stage}.log").open("ab") as log:
                code = subprocess.run(cmd, env=env, stdout=log, stderr=log, check=False).returncode
        if stage == "ci" and code == 0:
            ci = read(job / "ci-manifest.json")["repos"][0]["ci_capture"]
            details["deferred"] = ci["status"] == "deferred"
            details["ci_capture"] = ci
        paths = artifacts(stage, repo_dir)
        write(receipt_path, {"run_key": key, "exit": code, "seconds": round(time.monotonic() - started, 3),
                             "artifacts": {str(p.relative_to(repo_dir)): digest(p) for p in paths if p.is_file()}, **details})
        print(repo, stage, code, details.get("ci_capture", ""), flush=True)
        if code != 0:
            return False
    return True


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--work-dir", type=Path, required=True)
    parser.add_argument("--sdk-dir", type=Path, default=SDK)
    parser.add_argument("--archive", action="append", type=Path, default=[])
    parser.add_argument("--repo", action="append")
    parser.add_argument("--jobs", type=int, default=2)
    parser.add_argument("--heap-mb", type=int, default=8192)
    parser.add_argument("--retry-ci", action="store_true")
    args = parser.parse_args()
    for field in ("manifest", "work_dir", "sdk_dir"):
        setattr(args, field, getattr(args, field).resolve())
    args.archive = [p.resolve() for p in args.archive]
    args.gh = shutil.which("gh")
    plan = read(args.manifest)
    args.cli = args.sdk_dir / "packages/scan/dist/cli.js"
    revision = subprocess.check_output(["git", "-C", str(args.sdk_dir), "rev-parse", "HEAD"], text=True).strip()
    if not args.gh or not args.cli.exists() or plan["sdk_commit"] != revision:
        parser.error("Use the built SDK revision pinned by the manifest and an authenticated gh CLI")
    if plan["label_definition"] != TARGET or plan["horizons_days"] != HORIZONS:
        parser.error("Manifest must pin cr-0.2.0 with 14-, 30-, and 60-day horizons")
    if not 1 <= args.jobs <= 4:
        parser.error("--jobs must be between 1 and 4")
    entries = [entry for entry in plan["repos"] if entry["status"] in RUNNABLE]
    if args.repo:
        entries = [entry for entry in entries if entry["repo"] in args.repo]
    if not entries or args.repo and set(args.repo) != {ent["repo"] for ent in entries}:
        parser.error("Only runnable manifest entries can be scanned")
    pins = {"sdk_commit": revision, "manifest_sha256": digest(args.manifest), "as_of": plan["as_of"],
            "archives": [str(path) for path in args.archive]}
    key = hashlib.sha256(json.dumps(pins, sort_keys=True).encode()).hexdigest()
    existing_parent = next(p for p in (args.work_dir, *args.work_dir.parents) if p.is_dir())
    in_worktree = subprocess.run(
        ["git", "-C", str(existing_parent), "rev-parse", "--is-inside-work-tree"],
        capture_output=True, text=True, check=False,
    )
    if in_worktree.stdout.strip() == "true":
        parser.error("Keep the raw corpus outside Git working trees")
    args.work_dir.mkdir(parents=True, exist_ok=True)
    lock = (args.work_dir / ".lock").open("a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        parser.error("Another pilot runner owns this work directory")
    args.qualification = None
    if "qualification_sha256" in plan:
        path = args.work_dir / "qualification.json"
        if not path.is_file() or digest(path) != plan["qualification_sha256"]:
            parser.error("Qualification receipt must match the manifest hash")
        qualification = read(path)
        for field in ("window", "as_of", "roster_sha256"):
            if qualification.get(field) != plan[field]:
                parser.error(f"Qualification receipt must match manifest {field}")
        proofs = {row["repo"]: row["proof"] for row in qualification["repos"]}
        if set(proofs) != {row["repo"] for row in plan["repos"]} or any(
            proof["repo"] != repo or proof["status"] != "eligible" or proof["first_parent_prs"] < 500
            for repo, proof in proofs.items()
        ):
            parser.error("Qualification receipt must cover every manifest repository")
        args.qualification = proofs
    pinfile = args.work_dir / "run.json"
    # A separate work directory per manifest or cutoff retains earlier outputs.
    if pinfile.exists() and read(pinfile) != pins:
        parser.error("Work directory is pinned to different inputs")
    write(pinfile, pins)
    wrapper = args.work_dir / "bin"
    wrapper.mkdir(exist_ok=True)
    gh = wrapper / "gh"
    gh.write_text('#!/bin/sh\nif [ "$2" = graphql ]; then echo graphql; else echo rest; fi >> "$PILOT_CALLS"\nexec "$PILOT_GH" "$@"\n')
    gh.chmod(0o700)
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        futures = [pool.submit(run_repo, entry, plan, args, args.work_dir / "corpus", args.work_dir / "jobs", wrapper, key) for entry in entries]
        outcomes = []
        for future in futures:
            try:
                outcomes.append(future.result())
            except (ValueError, OSError, RuntimeError) as error:
                print(str(error), flush=True)
                outcomes.append(False)
    print(f"Completed {sum(outcomes)}/{len(outcomes)} repositories", flush=True)
    return int(not all(outcomes))


if __name__ == "__main__":
    raise SystemExit(main())
