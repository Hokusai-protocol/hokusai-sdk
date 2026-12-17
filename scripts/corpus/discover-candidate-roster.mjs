/**
 * HOK-3627. Public GitHub metadata only. GitHub bodies and landing messages
 * enter the pinned detector in memory. The cache contains no PR text.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const run = promisify(execFile);
const DAY = 86_400_000;
const MIN_MERGED = 500;
const TARGET = 1000;
const REPORT_REPOS = ['microsoft/playwright', 'triton-lang/triton', 'tldraw/tldraw', 'zed-industries/zed', 'denoland/deno'];
const LANGUAGES = ['TypeScript', 'Python', 'Java', 'JavaScript', 'Go', 'Rust', 'C++', 'C#', 'Ruby', 'PHP', 'Swift', 'Kotlin', 'Dart', 'Scala', 'C', 'Shell', 'Elixir', 'Zig'];
const LEADS = {
  'github-copilot': 'author:app/copilot-swe-agent',
  devin: 'author:app/devin-ai-integration',
  'cursor-background-agent': 'author:app/cursor',
  jules: 'author:app/google-labs-jules',
  'claude-code': '"claude.ai/code/session" in:body',
  codex: '"chatgpt.com/codex/tasks" in:body',
};
const EXTRA_LEADS = {
  'cursor-background-agent': ['author:app/cursoragent', '"cursor.com/agents" in:body'],
  devin: ['"app.devin.ai/sessions" in:body'],
  codex: ['author:app/chatgpt-codex-connector'],
  'claude-code': ['"Generated with Claude Code" in:body'],
};
const TARGETED = ['github-copilot', 'devin', 'cursor-background-agent', 'jules'];
const META = 'nameWithOwner isPrivate isArchived isFork diskUsage primaryLanguage{name} defaultBranchRef{name}';
const hash = (value) => createHash('sha256').update(value).digest('hex');
const sortText = (a, b) => a.localeCompare(b, 'en');
const chunks = (values, size) => Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, (i + 1) * size));

function save(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.partial`;
  writeFileSync(tmp, JSON.stringify(value) + '\n', { mode: 0o600 });
  renameSync(tmp, path);
}

function windowOf(from, until) {
  for (const day of [from, until]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
      throw new Error('Use valid YYYY-MM-DD dates for --from and --until');
    }
  }
  if (Date.parse(until) <= Date.parse(from)) throw new Error('--until must follow --from');
  return { from, until };
}
const toDay = (epoch) => new Date(epoch).toISOString().slice(0, 10);
const merged = ({ from, until }) => `is:pr is:merged is:public merged:${from}..${toDay(Date.parse(until) - DAY)}`;
const literal = JSON.stringify;
const validRepo = (repo) => typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo);
const validBranch = (branch) => typeof branch === 'string' && /^[\w./-]+$/.test(branch);

const TRANSIENT = /\b50[234]\b|timeout|temporar|unexpected EOF|something went wrong/i;

async function github(fields, stats, retries) {
  for (let attempt = 0; ; attempt++) {
    stats.requests++;
    try {
      const result = await run('gh', ['api', 'graphql', '-f', `query={${fields} rateLimit{remaining cost}}`], {
        encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 24 * 1024 * 1024,
      });
      const parsed = JSON.parse(result.stdout);
      if (!parsed.data) throw new Error('GraphQL returned no data');
      stats.points += parsed.data.rateLimit.cost;
      return parsed.data;
    } catch (error) {
      const detail = String(error.stderr || error.message);
      if (attempt >= retries || !(TRANSIENT.test(detail) || error.killed)) {
        throw new Error(`GitHub discovery request failed: ${error.killed ? 'request timeout' : detail.split('\n')[0].slice(0, 160)}`);
      }
      await new Promise((done) => setTimeout(done, 1500 * 2 ** attempt));
    }
  }
}

/** Resolve independent searches in bounded groups and checkpoint sanitized results. */
async function fetchTasks(tasks, { cache, stats }, batchSize) {
  const output = new Array(tasks.length);
  const pending = tasks.flatMap((task, i) => {
    const path = join(cache, `${hash(task.key)}.json`);
    if (existsSync(path)) {
      output[i] = JSON.parse(readFileSync(path, 'utf8'));
      stats.hits++;
      return [];
    }
    return [{ task, i, path }];
  });
  const batches = chunks(pending, batchSize);
  const total = batches.length;
  let next = 0;
  let stopped = false;
  async function fetchBatch(batch) {
    let response;
    try {
      response = await github(batch.map(({ task }, index) => `q${index}:${task.field}`).join('\n'), stats, batch.length === 1 ? 2 : 0);
    } catch (error) {
      if (batch.length === 1 || stopped || !TRANSIENT.test(error.message)) throw error;
      const middle = batch.length >>> 1;
      await fetchBatch(batch.slice(0, middle));
      await fetchBatch(batch.slice(middle));
      return;
    }
    for (const [index, { task, i, path }] of batch.entries()) {
      if (!(`q${index}` in response)) throw new Error('GitHub omitted a search result');
      const value = task.project(response[`q${index}`]);
      save(path, value);
      output[i] = value;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, total) }, async () => {
    try {
      while (!stopped && next < total) {
        await fetchBatch(batches[next++]);
        if (stats.requests % 25 === 0) process.stderr.write(`GitHub requests so far ${stats.requests}\n`);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  }));
  return output;
}

function normalizeMeta(node) {
  if (!node || !validRepo(node.nameWithOwner) || node.isPrivate !== false || node.isArchived !== false || !validBranch(node.defaultBranchRef?.name)) return null;
  return {
    repo: node.nameWithOwner,
    branch: node.defaultBranchRef.name,
    visibility: 'public',
    fork: node.isFork,
    language: node.primaryLanguage?.name ?? 'Unknown',
    disk_kib: node.diskUsage ?? null,
  };
}

const search = (query, fields, first = 1, after = null, type = 'ISSUE') =>
  `search(type:${type}, first:${first}, query:${literal(query)}${after ? `, after:${literal(after)}` : ''}){${fields}}`;

async function discoverSeeds(window, options) {
  const pushed = toDay(Date.parse(window.until) - 14 * DAY);
  const ordinary = LANGUAGES.map((language) => `is:public fork:false archived:false pushed:>=${pushed} created:<${window.until} language:${literal(language)} sort:stars-desc`);
  const seeds = new Map();
  const add = (raw, source) => {
    const m = normalizeMeta(raw);
    if (!m || (m.fork && source !== 'published')) return;
    const key = m.repo.toLowerCase();
    const existing = seeds.get(key) ?? { ...m, origins: [] };
    if (!existing.origins.includes(source)) existing.origins.push(source);
    seeds.set(key, existing);
  };
  const direct = REPORT_REPOS.map((repo) => {
    const [owner, name] = repo.split('/');
    return { key: `direct/1/${repo}`, field: `repository(owner:${literal(owner)},name:${literal(name)}){${META}}`, project: (node) => node };
  });
  for (const node of await fetchTasks(direct, options, 5)) add(node, 'published');

  let pages = ordinary.map((query) => ({ query, after: null }));
  for (let page = 0; page < options.pages && pages.length; page++) {
    const results = await fetchTasks(pages.map(({ query, after }) => ({
      key: `inventory/1/${query}/${after ?? ''}`,
      field: search(query, `pageInfo{hasNextPage endCursor} nodes{... on Repository{${META}}}`, 100, after, 'REPOSITORY'),
      project: (data) => data,
    })), options, 1);
    for (const result of results) for (const node of result.nodes) add(node, 'traffic_seed');
    pages = pages.flatMap(({ query }, i) => results[i].pageInfo.hasNextPage ? [{ query, after: results[i].pageInfo.endCursor }] : []);
  }

  const span = Date.parse(window.until) - Date.parse(window.from);
  const base = Date.parse(window.from);
  const bounds = Array.from({ length: 9 }, (_, i) => toDay(base + Math.floor(span / DAY * i / 8) * DAY));
  const leads = TARGETED.flatMap((agent) => [LEADS[agent], ...(EXTRA_LEADS[agent] ?? [])].flatMap((lead) =>
    bounds.slice(0, -1).flatMap((from, i) => {
      const until = bounds[i + 1];
      if (from === until) return [];
      const query = `${merged({ from, until })} ${lead} sort:comments-desc`;
      return [{
        key: `targeted/1/${query}`,
        agent,
        field: search(query, `nodes{... on PullRequest{repository{${META}}}}`, 100),
        project: (data) => data.nodes.map((pr) => pr?.repository).filter(Boolean),
      }];
    }),
  ));
  const hits = await fetchTasks(leads, options, 1);
  for (const [i, repos] of hits.entries()) for (const repo of repos) add(repo, leads[i].agent);
  return [...seeds.values()].sort((a, b) => sortText(a.repo, b.repo));
}

async function measureTraffic(seeds, window, options) {
  const counts = await fetchTasks(seeds.map(({ repo, branch }) => {
    const query = `${merged(window)} repo:${repo} base:${branch}`;
    return { key: `volume/1/${query}`, field: search(query, 'issueCount'), project: (data) => data.issueCount };
  }), options, 16);
  return seeds.map((seed, index) => ({ ...seed, merged_prs: counts[index] }));
}

async function main() {
  const { values } = parseArgs({ options: {
    from: { type: 'string', default: '2026-04-01' },
    until: { type: 'string', default: '2026-08-01' },
    out: { type: 'string' },
    cache: { type: 'string' },
    pages: { type: 'string', default: '2' },
    stage: { type: 'string', default: 'roster' },
    size: { type: 'string', default: String(ROSTER_SIZE) },
    exclude: { type: 'string' },
  } });
  if (!values.out || !values.cache) throw new Error('Pass --out <file> and --cache <directory>');
  const window = windowOf(values.from, values.until);
  const pages = Number(values.pages);
  if (!Number.isSafeInteger(pages) || pages < 1 || pages > 10) throw new Error('--pages must be 1–10');
  if (values.stage !== 'inventory' && values.stage !== 'roster') throw new Error('--stage must be inventory or roster');
  const size = Number(values.size);
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('--size must be a positive integer');
  const excluded = new Set((values.exclude ? JSON.parse(readFileSync(resolve(values.exclude), 'utf8')) : []).map((repo) => repo.toLowerCase()));
  const stats = { requests: 0, points: 0, hits: 0 };
  const options = { cache: resolve(values.cache), pages, stats };
  const seeds = (await discoverSeeds(window, options)).filter(({ repo }) => !excluded.has(repo.toLowerCase()));
  process.stderr.write(`Checking default-branch merge volume for ${seeds.length} public repositories\n`);
  const volumes = await measureTraffic(seeds, window, options);
  const eligible = volumes.filter((repo) => repo.merged_prs >= MIN_MERGED);
  process.stderr.write(`${eligible.length} repositories passed the ${MIN_MERGED}-merge threshold\n`);
  if (values.stage === 'inventory') {
    save(resolve(values.out), { window, stats, seeds: seeds.length, eligible });
    return;
  }
  await produceRoster(eligible, window, options, resolve(values.out), seeds.length, { size, exclude: excluded.size });
}

const SEARCH_SAMPLE = 40;
const TRAFFIC_SAMPLE = 24;
const ROSTER_SIZE = 250;

export function detectPr(node, repo, window, attribute) {
  if (
    !Number.isSafeInteger(node?.number) || node.baseRefName !== repo.branch ||
    !Number.isFinite(Date.parse(node.mergedAt)) ||
    Date.parse(node.mergedAt) < Date.parse(window.from) || Date.parse(node.mergedAt) >= Date.parse(window.until)
  ) return null;
  const bodyAtMerge = node.lastEditedAt === null || Date.parse(node.lastEditedAt) <= Date.parse(node.mergedAt);
  const result = attribute({
    authorLogin: node.author?.login ?? null,
    authorType: node.author?.__typename ?? null,
    headRef: node.headRefName,
    headSha: node.headRefOid,
    title: node.title,
    body: bodyAtMerge ? node.body : null,
    commits: [],
    landingMessage: node.mergeCommit?.message ?? null,
    labels: [],
  });
  return { number: node.number, agent: result.agent, signals: result.signals };
}

function signalTask(repo, window, detector, { lead, agent, limit, order = 'desc' }) {
  const fields = 'issueCount pageInfo{hasNextPage} nodes{... on PullRequest{number mergedAt baseRefName author{login __typename} headRefName headRefOid title body lastEditedAt mergeCommit{message}}}';
  const query = `${merged(window)} repo:${repo.repo} base:${repo.branch} ${lead} sort:created-${order}`.replace(/ +/g, ' ');
  return {
    key: `verified/1/${detector.PUBLIC_AGENT_ATTRIBUTION_VERSION}/${limit}/${query}`,
    repo: repo.repo,
    route: { lead, agent, limit },
    field: search(query, fields, limit),
    project: (data) => ({
      search_hits: data.issueCount,
      has_more: data.pageInfo.hasNextPage,
      verified: data.nodes.map((node) => detectPr(node, repo, window, detector.attributePublicAgent)).filter(Boolean),
    }),
  };
}

function signalTasks(repos, window, detector) {
  const routes = [
    ...Object.entries(LEADS).map(([agent, lead]) => ({ agent, lead, limit: SEARCH_SAMPLE })),
    ...Object.entries(EXTRA_LEADS).flatMap(([agent, leads]) => leads.map((lead) => ({ agent, lead, limit: SEARCH_SAMPLE }))),
    { agent: null, lead: '', limit: TRAFFIC_SAMPLE },
  ];
  return repos.flatMap((repo) => routes.map((route) => signalTask(repo, window, detector, route)));
}

function summarizeSignals(repos, tasks, evidence) {
  const measurements = new Map(repos.map(({ repo }) => [repo, { prs: new Map(), search_truncated: false }]));
  for (const [i, task] of tasks.entries()) {
    const result = evidence[i];
    const measurement = measurements.get(task.repo);
    if (result.has_more) measurement.search_truncated = true;
    for (const row of result.verified) {
      const existing = measurement.prs.get(row.number);
      // A later view of the same PR cannot turn a conflict into a counted row.
      if (existing && existing.agent !== row.agent) {
        measurement.prs.set(row.number, { number: row.number, agent: null, signals: [] });
      } else if (!existing) measurement.prs.set(row.number, row);
    }
  }
  return repos.map((repo) => {
    const { prs, search_truncated } = measurements.get(repo.repo);
    const agent_signals = {};
    const signal_types = {};
    for (const row of prs.values()) {
      if (!row.agent) continue;
      agent_signals[row.agent] = (agent_signals[row.agent] ?? 0) + 1;
      for (const signal of row.signals) signal_types[signal] = (signal_types[signal] ?? 0) + 1;
    }
    return {
      ...repo,
      checked_prs: prs.size,
      search_truncated,
      agent_signals,
      signal_types,
      named_prs: Object.values(agent_signals).reduce((sum, count) => sum + count, 0),
    };
  });
}

const band = (repo) => repo.disk_kib === null ? 'unknown' : repo.disk_kib < 50 * 1024 ? 'under_50_mib' : repo.disk_kib < 250 * 1024 ? '50_to_250_mib' : '250_mib_or_more';
const orderedSizes = ['under_50_mib', '50_to_250_mib', '250_mib_or_more', 'unknown'];
function ordinaryRepos(repos, quota) {
  const languages = new Map();
  for (const repo of [...repos].sort((a, b) => b.merged_prs - a.merged_prs || sortText(a.repo, b.repo))) {
    const bands = languages.get(repo.language) ?? new Map();
    const size = band(repo);
    const group = bands.get(size) ?? [];
    group.push(repo);
    bands.set(size, group);
    languages.set(repo.language, bands);
  }
  const names = [...languages.keys()].sort(sortText);
  const selected = [];
  for (let round = 0; selected.length < quota; round++) {
    const before = selected.length;
    for (const language of names) {
      const bands = languages.get(language);
      const size = orderedSizes.map((_, offset) => orderedSizes[(round + offset) % orderedSizes.length]).find((key) => bands.get(key)?.length);
      if (!size) continue;
      selected.push(bands.get(size).shift());
      if (selected.length === quota) break;
    }
    if (selected.length === before) break;
  }
  return selected;
}

export function selectRoster(repos, size = ROSTER_SIZE, quota = Math.round(size / 4)) {
  const published = repos.filter((repo) => repo.origins.includes('published'));
  const ordinary = ordinaryRepos(repos.filter((repo) => !published.includes(repo)), quota);
  const reserved = new Set([...published, ...ordinary].map(({ repo }) => repo));
  const ranked = repos.filter((repo) => repo.named_prs && !reserved.has(repo.repo))
    .sort((a, b) => b.named_prs - a.named_prs || sortText(a.repo, b.repo));
  const selected = [];
  const byLanguage = new Map();
  const bySize = new Map();
  const count = (repo) => {
    byLanguage.set(repo.language, (byLanguage.get(repo.language) ?? 0) + 1);
    bySize.set(band(repo), (bySize.get(band(repo)) ?? 0) + 1);
  };
  for (const repo of [...published, ...ordinary]) count(repo);
  const addSignal = (repo) => {
    if (reserved.has(repo.repo)) return false;
    if ((byLanguage.get(repo.language) ?? 0) >= Math.ceil(size * 0.35) || (bySize.get(band(repo)) ?? 0) >= Math.ceil(size * 0.65)) return false;
    count(repo);
    reserved.add(repo.repo);
    selected.push(repo);
    return true;
  };
  const perAgentReserve = Math.floor((size - reserved.size) / 12);
  // Give each pilot gap some seats before the overall ranking can fill them
  // with much more common markers. Each queue is ordered by that agent's count.
  for (const agent of TARGETED) {
    let remaining = perAgentReserve;
    const targeted = ranked.filter((repo) => repo.agent_signals?.[agent])
      .sort((a, b) => b.agent_signals[agent] - a.agent_signals[agent] || sortText(a.repo, b.repo));
    for (const repo of targeted) {
      if (remaining <= 0 || reserved.size >= size) break;
      if (addSignal(repo)) remaining--;
    }
  }
  for (const repo of ranked) {
    if (reserved.size >= size) break;
    addSignal(repo);
  }
  // Prefer the higher-signal reserve if the measured pool cannot fill the
  // requested roster under one of the diversity caps.
  for (const repo of ranked) {
    if (reserved.size >= size) break;
    if (reserved.has(repo.repo)) continue;
    reserved.add(repo.repo);
    selected.push(repo);
  }
  const lane = (list, selection) => list.map((repo) => ({ ...repo, size_band: band(repo), selection, status: 'candidate' }));
  return [...lane(published, 'published'), ...lane(selected, 'agent_signals'), ...lane(ordinary, 'ordinary_traffic')];
}

async function produceRoster(eligible, window, options, out, seeds, { size, exclude }) {
  const quota = Math.round(size / 4);
  const detector = await import('../../packages/scan/dist/attribution/public-agents.js');
  const tasks = signalTasks(eligible, window, detector);
  process.stderr.write(`Verifying detector signals across ${tasks.length} bounded searches\n`);
  const evidence = await fetchTasks(tasks, options, 9);
  const initial = summarizeSignals(eligible, tasks, evidence);
  const shortlist = selectRoster(initial, size, quota);
  const shortlisted = new Map(shortlist.map((repo) => [repo.repo, repo]));
  // Spend additional requests where a capped search could narrow a pilot gap.
  const expanded = TARGETED.flatMap((agent) => {
    if (shortlist.reduce((sum, repo) => sum + (repo.agent_signals[agent] ?? 0), 0) >= TARGET) return [];
    return tasks.flatMap((task, i) => task.route.agent === agent && evidence[i].has_more && shortlisted.has(task.repo)
      ? [{ task, hits: evidence[i].search_hits }] : [])
      .sort((a, b) => b.hits - a.hits || sortText(a.task.repo, b.task.repo))
      .slice(0, 8)
      .map(({ task }) => signalTask(shortlisted.get(task.repo), window, detector, { ...task.route, limit: 100 }));
  });
  const extra = await fetchTasks(expanded, options, 2);
  const refined = expanded.length ? summarizeSignals(eligible, [...tasks, ...expanded], [...evidence, ...extra]) : initial;
  const refinedSelection = selectRoster(refined, size, quota);
  const earliest = TARGETED.flatMap((agent) => {
    const gap = TARGET - refinedSelection.reduce((sum, repo) => sum + (repo.agent_signals[agent] ?? 0), 0);
    if (gap <= 0 || gap > 150) return [];
    return expanded.filter((task, i) => task.route.agent === agent && extra[i].has_more).slice(0, 4)
      .map((task) => signalTask(shortlisted.get(task.repo), window, detector, { ...task.route, order: 'asc' }));
  });
  const earlyEvidence = await fetchTasks(earliest, options, 2);
  const measured = earliest.length ? summarizeSignals(eligible, [...tasks, ...expanded, ...earliest], [...evidence, ...extra, ...earlyEvidence]) : refined;
  const repos = selectRoster(measured, size, quota);
  const coverage = Object.fromEntries(detector.PUBLIC_AGENTS.map((agent) => {
    const contributing_repos = repos.flatMap((repo) => repo.agent_signals[agent] ? [{ repo: repo.repo, count: repo.agent_signals[agent] }] : [])
      .sort((a, b) => b.count - a.count || sortText(a.repo, b.repo));
    const confirmed_prs = contributing_repos.reduce((sum, repo) => sum + repo.count, 0);
    const qualified_pool_confirmed_prs = measured.reduce((sum, repo) => sum + (repo.agent_signals[agent] ?? 0), 0);
    return [agent, { confirmed_prs, target: TARGET, gap: Math.max(0, TARGET - confirmed_prs), qualified_pool_confirmed_prs, contributing_repos }];
  }));
  const tally = (key) => Object.fromEntries([...new Set(repos.map((repo) => repo[key]))].sort(sortText)
    .map((value) => [value, repos.filter((repo) => repo[key] === value).length]));
  const report = {
    manifest_version: '0.1.0',
    issue: 'HOK-3627',
    window: { merged_from: window.from, merged_until: window.until },
    maturity_cutoff: new Date(Date.parse(window.until) + 61 * DAY).toISOString(),
    detector: {
      version: detector.PUBLIC_AGENT_ATTRIBUTION_VERSION,
      source_sha256: hash(readFileSync(new URL('../../packages/scan/src/attribution/public-agents.ts', import.meta.url))),
    },
    sampling: {
      metric: 'verified_named_pr_lower_bound',
      minimum_default_branch_merges: MIN_MERGED,
      per_signal_query_limit: SEARCH_SAMPLE,
      targeted_followup_query_limit: 100,
      targeted_followup_queries: expanded.length + earliest.length,
      per_repo_traffic_sample: TRAFFIC_SAMPLE,
      ordinary_traffic_target: quota,
      roster_target: size,
      qualification: 'Public, active, default-branch GitHub merged PRs. Corpus enumeration checks first-parent eligibility.',
    },
    totals: {
      ...(exclude ? { excluded: exclude } : {}),
      discovered: seeds,
      qualified: eligible.length,
      roster: repos.length,
      selection: tally('selection'),
      languages: tally('language'),
      sizes: tally('size_band'),
    },
    coverage,
    repos,
    alternates: [],
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  process.stdout.write(JSON.stringify({ ...report.totals, coverage: Object.fromEntries(Object.entries(coverage).map(([agent, values]) => [agent, { confirmed_prs: values.confirmed_prs, gap: values.gap }])), api: options.stats }) + '\n');
  // With exclusions a short roster is an answer, not a failure: the pool is used up.
  if (!exclude && (repos.length < size || repos.filter((repo) => repo.selection === 'published').length !== REPORT_REPOS.length)) process.exitCode = 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
