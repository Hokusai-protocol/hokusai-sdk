#!/usr/bin/env node
// Compares rebuilt corpus repo reports (arbiter_report/v2) with the open
// dataset's prs.csv.gz before upload (HOK-3681).
//
// For each repo it reconstructs the dataset's eligible_30 population from the
// report alone: not a dependency bot, a mature cr-0.2.0 30-day target, and not
// a bot that names no agent. Over that population it compares agent share and
// the 30-day rework rate, and lists every PR whose eligibility, agent flag,
// agent name or outcome differs. Any difference in names fails the repo, as
// does a name on a PR that is not an agent PR (HOK-3686).
//
// Usage: node check-report-parity.mjs <reports-dir> <prs.csv.gz> [--tolerance <points>] [--out <file.json>]
// Exits 1 when any repo differs by more than the tolerance (default 0.5 points)
// or is missing on either side.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const TARGET = 'cr-0.2.0';
const HORIZON = 30;

/** Rows of a CSV with a header line; handles quoted fields. */
export function parseCsv(text) {
  const records = [];
  let row = [],
    field = '',
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') ((field += '"'), i++);
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') (row.push(field), (field = ''));
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      (row.push(field), records.push(row), (row = []), (field = ''));
    } else field += c;
  }
  if (field || row.length) (row.push(field), records.push(row));
  const [header, ...body] = records.filter((r) => r.length > 1 || r[0]);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
}

/**
 * The dataset's per-PR view: eligible, named agent and reworked, keyed by PR
 * number, per repo. Repo keys are lowercase: GitHub names ignore case.
 */
export function datasetPrs(rows) {
  const byRepo = new Map();
  for (const r of rows) {
    if (r.in_window !== 'true') continue;
    const prs = byRepo.get(r.repo.toLowerCase()) ?? new Map();
    prs.set(Number(r.pr_number), {
      eligible: r.eligible_30 === 'true',
      agent: r.agent !== '',
      name: r.agent || null,
      rework: r.rework_30 === 'true',
    });
    byRepo.set(r.repo.toLowerCase(), prs);
  }
  return byRepo;
}

/** The same view rebuilt from one report. */
export function reportPrs(report) {
  const prs = new Map();
  for (const pr of report.prs) {
    const t = pr.targets.find(
      (x) => x.target === TARGET && x.horizon_days === HORIZON,
    );
    const agent = pr.agent_at_merge === 'agent';
    const eligible =
      pr.dependency_bot === false &&
      typeof pr.author_is_bot === 'boolean' &&
      t?.status === 'mature' &&
      !(!agent && pr.author_is_bot);
    prs.set(pr.pr_number, {
      eligible,
      agent,
      name: pr.attribution?.harness?.id ?? null,
      rework: t?.positive === true,
    });
  }
  return prs;
}

const pct = (k, n) => (n ? (100 * k) / n : null);

function rates(prs) {
  const e = [...prs.values()].filter((p) => p.eligible);
  return {
    eligible_30: e.length,
    agent_share: pct(e.filter((p) => p.agent).length, e.length),
    rework_rate: pct(e.filter((p) => p.rework).length, e.length),
  };
}

/** One repo's comparison. */
export function compareRepo(repo, report, dataset, tolerance) {
  const got = rates(report),
    want = rates(dataset);
  const mismatches = {
    eligibility: [],
    agent: [],
    name: [],
    name_without_agent: [],
    rework: [],
    only_in_report: [],
    only_in_dataset: [],
  };
  for (const [n, p] of report) {
    if (p.name && !p.agent) mismatches.name_without_agent.push(n);
    const d = dataset.get(n);
    if (!d) {
      mismatches.only_in_report.push(n);
      continue;
    }
    if (p.eligible !== d.eligible) mismatches.eligibility.push(n);
    else if (p.eligible && p.agent !== d.agent) mismatches.agent.push(n);
    else if (p.eligible && p.rework !== d.rework) mismatches.rework.push(n);
    if (p.eligible && d.eligible && p.name !== d.name) mismatches.name.push(n);
  }
  for (const n of dataset.keys())
    if (!report.has(n)) mismatches.only_in_dataset.push(n);
  const gap = (a, b) =>
    a === null && b === null
      ? 0
      : a === null || b === null
        ? Infinity
        : Math.abs(a - b);
  const agentGap = gap(got.agent_share, want.agent_share),
    reworkGap = gap(got.rework_rate, want.rework_rate);
  return {
    repo,
    ok:
      agentGap <= tolerance &&
      reworkGap <= tolerance &&
      !mismatches.name.length &&
      !mismatches.name_without_agent.length,
    report: got,
    dataset: want,
    agent_gap: agentGap,
    rework_gap: reworkGap,
    mismatches: Object.fromEntries(
      Object.entries(mismatches).map(([k, v]) => [
        k,
        { count: v.length, sample: v.slice(0, 10) },
      ]),
    ),
  };
}

export function checkParity(reportsDir, csvPath, tolerance = 0.5) {
  const dataset = datasetPrs(
    parseCsv(gunzipSync(readFileSync(csvPath)).toString('utf8')),
  );
  const results = [],
    seen = new Set();
  for (const file of readdirSync(reportsDir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.summary.json'))
    .sort()) {
    const report = JSON.parse(readFileSync(join(reportsDir, file), 'utf8'));
    const repo = `${report.repo.owner}/${report.repo.name}`;
    seen.add(repo.toLowerCase());
    const want = dataset.get(repo.toLowerCase());
    if (!want) results.push({ repo, ok: false, error: 'not in dataset' });
    else results.push(compareRepo(repo, reportPrs(report), want, tolerance));
  }
  for (const repo of dataset.keys())
    if (!seen.has(repo)) results.push({ repo, ok: false, error: 'no report' });
  return results;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const flag = (name) => {
    const i = args.indexOf(name);
    return i === -1 ? undefined : args.splice(i, 2)[1];
  };
  const tolerance = Number(flag('--tolerance') ?? 0.5);
  const out = flag('--out');
  const [reportsDir, csvPath] = args;
  if (!reportsDir || !csvPath)
    throw new Error(
      'Usage: node check-report-parity.mjs <reports-dir> <prs.csv.gz> [--tolerance <points>] [--out <file.json>]',
    );
  const results = checkParity(resolve(reportsDir), resolve(csvPath), tolerance);
  if (out) writeFileSync(out, JSON.stringify(results, null, 2) + '\n');
  const failed = results.filter((r) => !r.ok);
  const fmt = (v) => (v === null ? '—' : v.toFixed(1));
  for (const r of failed)
    console.log(
      r.error
        ? `FAIL ${r.repo}: ${r.error}`
        : `FAIL ${r.repo}: agent ${fmt(r.report.agent_share)} vs ${fmt(r.dataset.agent_share)}, rework ${fmt(r.report.rework_rate)} vs ${fmt(r.dataset.rework_rate)}, eligible ${r.report.eligible_30} vs ${r.dataset.eligible_30}, names differ on ${r.mismatches.name.count} PRs, named without an agent ${r.mismatches.name_without_agent.count}`,
    );
  console.log(
    `${results.length - failed.length}/${results.length} repos within ${tolerance} points`,
  );
  if (failed.length) process.exitCode = 1;
}
