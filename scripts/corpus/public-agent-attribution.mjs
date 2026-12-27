#!/usr/bin/env node
/** Replay the public-agent protocol on the pinned 30-day public corpus. */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  attributePublicAgent,
  PUBLIC_AGENTS,
  PUBLIC_AGENT_ATTRIBUTION_VERSION,
} from '../../packages/scan/dist/attribution/public-agents.js';
import { chunkNumbers } from '../../packages/scan/dist/corpus/feature-capture.js';
import {
  loadEvidenceChunk,
  readRecords,
} from '../../packages/scan/dist/corpus/feature-run.js';
import {
  bodyAt,
  labelsAt,
  titleAt,
} from '../../packages/scan/dist/corpus/features.js';
import { readPinnedRows } from './phase-two-exit.mjs';

const root = 'fixtures/arbiter/corpus';
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const digest = (text) => createHash('sha256').update(text).digest('hex');
const MIN_AUDIT = 100;
const seed = 'hok-3611-public-agent-audit-1.0.0';
const jsonl = (rows) =>
  rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');

function landingMessages(dir, records) {
  const shas = [
    ...new Set(records.filter((r) => !r.batched).map((r) => r.merge_sha)),
  ];
  if (shas.some((sha) => !/^[a-f0-9]{40}$/.test(sha)))
    throw new Error('Invalid landing SHA');
  if (!shas.length) return new Map();
  const output = execFileSync(
    'git',
    [
      '-C',
      join(dir, 'repo.git'),
      'log',
      '--no-walk=unsorted',
      '--stdin',
      '--format=%H%x00%B',
      '-z',
    ],
    {
      input: shas.join('\n') + '\n',
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    },
  );
  const tokens = output.split('\0');
  const messages = new Map();
  for (let i = 0; i < tokens.length - 1; i += 2)
    messages.set(tokens[i], tokens[i + 1]);
  if (shas.some((sha) => !messages.has(sha)))
    throw new Error('Landing history is incomplete');
  return messages;
}

async function eligibleRecords(dir, repo, source, expected, window) {
  const records = readRecords(dir);
  const byNumber = new Map(records.map((row) => [row.pr_number, row]));
  const eligible = new Map();
  const pin = source.inputs.find(
    (row) => row.repo === repo && row.file === 's2.jsonl.gz',
  );
  await readPinnedRows(join(dir, pin.file), pin, (row) => {
    if (row.horizon_days !== 30 || row.outcome.report_outcome === null) return;
    const number = Number(row.prUrl.split('/').at(-1));
    const record = byNumber.get(number);
    if (!record || record.repo !== repo || record.pr_url !== row.prUrl) {
      throw new Error(`PIN mismatch for ${repo}#${number}`);
    }
    const at = Date.parse(record.merged_at);
    if (at >= Date.parse(window.from) && at < Date.parse(window.until))
      eligible.set(number, record);
  });
  if (eligible.size !== expected)
    throw new Error(`Eligibility changed for ${repo}`);
  const features = readJson(join(root, 'hok-3023-feature-run-manifest.json'));
  const featurePin = features.repos.find((row) => row.repo === repo);
  const featureNumbers = [];
  await readPinnedRows(join(dir, 'features.jsonl.gz'), featurePin, (row) => {
    featureNumbers.push(row.pr_number);
    const record = eligible.get(row.pr_number);
    if (
      record &&
      (row.repo !== repo ||
        row.merge_sha !== record.merge_sha ||
        Date.parse(row.as_of) !== Date.parse(record.merged_at))
    ) {
      throw new Error(`Frozen feature identity changed in ${repo}`);
    }
  });
  const captured = new Set(featureNumbers);
  if ([...eligible.keys()].some((number) => !captured.has(number)))
    throw new Error(`Unpinned PR in ${repo}`);
  return { featureNumbers, eligible };
}

function summarize(repo, rows) {
  const agents = Object.fromEntries(
    PUBLIC_AGENTS.map((agent) => [agent, { marked: 0, model: 0 }]),
  );
  let unknown = 0;
  let multiple = 0;
  let inherited = 0;
  for (const row of rows) {
    if (row.agent === 'multiple') multiple++;
    else if (row.agent) {
      agents[row.agent].marked++;
      if (row.model) agents[row.agent].model++;
    } else {
      unknown++;
      if (row.unknownReason === 'inherited_upstream') inherited++;
    }
  }
  return {
    repo,
    eligible: rows.length,
    unknown,
    multiple,
    inherited,
    agents,
  };
}

function markdown(summary) {
  const pct = (num, den) => (den ? `${((100 * num) / den).toFixed(2)}%` : '—');
  const table = [summary.totals, ...summary.repos].map((row) =>
    [
      row.repo,
      row.eligible,
      ...PUBLIC_AGENTS.map((agent) => {
        const n = row.agents[agent].marked;
        return `${n} (${pct(n, row.eligible)})`;
      }),
      `${row.multiple} (${pct(row.multiple, row.eligible)})`,
      `${row.unknown} (${pct(row.unknown, row.eligible)})`,
    ].join(' | '),
  );
  return [
    '# Public agent attribution coverage',
    '',
    `Protocol ${summary.protocol_version}. Window ${summary.window.from.slice(0, 10)} through ${summary.window.until.slice(0, 10)} (exclusive). Eligible merged PRs have a 30-day outcome in the pinned 18-repo cohort. Percentages use all eligible PRs in the row as the denominator.`,
    '',
    `| Repository | Eligible | ${PUBLIC_AGENTS.join(' | ')} | Multiple agents | Unknown agent |`,
    `| ${Array(PUBLIC_AGENTS.length + 4)
      .fill('---')
      .join(' | ')} |`,
    ...table.map((line) => `| ${line} |`),
    '',
    '| Agent | Marked PRs | Explicit model | Audit sample available |',
    '| --- | ---: | ---: | ---: |',
    ...PUBLIC_AGENTS.map((agent) => {
      const row = summary.totals.agents[agent];
      return `| ${agent} | ${row.marked} | ${row.model} (${pct(row.model, row.marked)}) | ${summary.audit.sample[agent]}/${MIN_AUDIT} |`;
    }),
    '',
    `Unknown agent includes ${summary.totals.inherited} inherited-upstream PRs. Unknown provenance does not establish human authorship. Explicit model coverage uses marked PRs for that agent as the denominator.`,
    '',
    'These are observable signal counts. Independent human precision results are pending.',
    '',
  ].join('\n');
}

function writeReview(dir, rows, rawById) {
  const sample = {};
  const items = [];
  for (const agent of PUBLIC_AGENTS) {
    const selected = rows
      .filter((row) => row.agent === agent)
      .sort((a, b) => a.id.localeCompare(b.id))
      .slice(0, MIN_AUDIT);
    sample[agent] = selected.length;
    items.push(...selected);
  }
  items.sort((a, b) => a.id.localeCompare(b.id));
  const key = items.map(({ id, agent }) => ({ id, agent }));
  const labels = key.map(({ id }) => ({
    id,
    agent: null,
    verdict: null,
    reviewer: null,
    rationale: null,
  }));
  writeFileSync(
    join(dir, 'review-evidence.jsonl'),
    jsonl(items.map(({ id }) => ({ id, ...rawById.get(id) }))),
    { mode: 0o600 },
  );
  writeFileSync(join(dir, 'review-key.jsonl'), jsonl(key), { mode: 0o600 });
  writeFileSync(join(dir, 'review-labels.blank.jsonl'), jsonl(labels), {
    mode: 0o600,
  });
  return sample;
}

async function run({ cacheDir, outDir, privateDir }) {
  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  if (
    spawnSync('git', ['-C', privateDir, 'rev-parse', '--show-toplevel'])
      .status === 0
  ) {
    throw new Error('Review evidence must stay outside a git worktree');
  }
  const source = readJson(join(root, 'hok-3022-run-manifest.json'));
  const baseline = readJson(join(root, 'hok-2822-exit-audit.json'));
  const { window } = baseline;
  const allRows = [];
  const summaries = [];
  const rawById = new Map();
  for (const repoBase of baseline.repos) {
    const repo = repoBase.repo;
    const dir = join(cacheDir, repo.replace('/', '__'));
    const { featureNumbers, eligible } = await eligibleRecords(
      dir,
      repo,
      source,
      repoBase.attribution.eligible,
      window,
    );
    const landing = landingMessages(dir, [...eligible.values()]);
    const rows = [];
    const candidates = new Map();
    for (const chunk of chunkNumbers(featureNumbers)) {
      if (!chunk.some((number) => eligible.has(number))) continue;
      const { evidence } = loadEvidenceChunk(dir, chunk);
      for (const number of chunk) {
        const record = eligible.get(number);
        if (!record) continue;
        const entry = evidence.get(number);
        const asOf = record.merged_at;
        if (
          entry?.merged_at &&
          Date.parse(entry.merged_at) !== Date.parse(asOf)
        ) {
          throw new Error(`Evidence merge time differs for ${repo}#${number}`);
        }
        const input = {
          authorLogin: record.author_login,
          authorType: record.author_type,
          headRef: entry?.head_ref ?? null,
          headSha: record.head_sha,
          title: entry ? titleAt(entry, asOf) : null,
          body: entry ? bodyAt(entry, asOf) : null,
          labels: entry ? (labelsAt(entry, asOf) ?? []) : [],
          commits:
            entry?.commits.map((c) => ({
              message: c.message,
              authorEmail: c.author_email,
              authorLogin: c.author_login,
            })) ?? [],
          landingMessage: record.batched ? null : landing.get(record.merge_sha),
        };
        const id = digest(`${seed}|${repo}|${number}`);
        const attribution = attributePublicAgent(input);
        rows.push({
          id,
          repo,
          pr_number: number,
          merged_at: asOf,
          ...attribution,
        });
        if (attribution.agent) {
          const group = candidates.get(attribution.agent) ?? [];
          group.push({ id, pr_url: record.pr_url, merged_at: asOf, ...input });
          group.sort((a, b) => a.id.localeCompare(b.id));
          if (group.length > MIN_AUDIT) group.pop();
          candidates.set(attribution.agent, group);
        }
      }
    }
    if (rows.length !== eligible.size)
      throw new Error(`Output lost eligible rows for ${repo}`);
    for (const group of candidates.values()) {
      for (const { id, ...evidence } of group) rawById.set(id, evidence);
    }
    allRows.push(...rows);
    summaries.push(summarize(repo, rows));
    process.stderr.write(`Measured ${repo}: ${rows.length} eligible PRs\n`);
  }
  const summary = {
    protocol_version: PUBLIC_AGENT_ATTRIBUTION_VERSION,
    corpus_run_id: source.run_id,
    window,
    totals: summarize('All repos', allRows),
    repos: summaries,
    audit: {
      required_per_agent: MIN_AUDIT,
      sample: writeReview(privateDir, allRows, rawById),
      human_precision: null,
    },
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, 'public-agent-coverage.json'),
    JSON.stringify(summary, null, 2) + '\n',
  );
  writeFileSync(join(outDir, 'public-agent-coverage.md'), markdown(summary));
  writeFileSync(
    join(outDir, 'public-agent-rows.jsonl'),
    jsonl(
      allRows.map(({ id, ...row }) => {
        if (!id) throw new Error('Missing stable row ID');
        return row;
      }),
    ),
  );
}

const { values } = parseArgs({
  options: {
    'cache-dir': { type: 'string' },
    'out-dir': { type: 'string' },
    'private-dir': { type: 'string' },
  },
});
if (!values['cache-dir'] || !values['out-dir'] || !values['private-dir']) {
  throw new Error(
    'Usage: public-agent-attribution.mjs --cache-dir DIR --out-dir DIR --private-dir DIR',
  );
}
await run({
  cacheDir: values['cache-dir'],
  outDir: values['out-dir'],
  privateDir: values['private-dir'],
});
