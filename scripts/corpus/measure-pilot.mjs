import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { canonicalHash } from '../../packages/core/dist/index.js';
import { readGzipJsonlMembers } from '../../packages/scan/dist/corpus/cli.js';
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
  titleAt,
  labelsAt,
} from '../../packages/scan/dist/corpus/features.js';

const [planArg, snapshotArg, ...selectedRepos] = process.argv.slice(2);
if (!planArg || !snapshotArg)
  throw new Error(
    'Usage: node measure-pilot.mjs <manifest> <work-dir> [repo ...]',
  );
const planFile = resolve(planArg);
const plan = JSON.parse(readFileSync(planFile));
const snapshot = resolve(snapshotArg);
const name = selectedRepos.length ? 'canary' : 'pilot';
const out = join(snapshot, 'derived');
mkdirSync(out, { recursive: true, mode: 0o700 });
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const rows = (file) =>
  gunzipSync(readFileSync(file))
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
const number = (r) => Number(r.prUrl.split('/').at(-1));
const newCounts = () => ({
  prs: 0,
  primary: 0,
  named: 0,
  explicit_model: 0,
  no_text: { title: 0, body: 0, diff: 0 },
  capture_misses: 0,
  horizons: Object.fromEntries(
    plan.horizons_days.map((h) => [
      h,
      { mature: 0, immature: 0, unresolved: 0, positive: 0, resolved: 0 },
    ]),
  ),
  agents: Object.fromEntries(
    [...PUBLIC_AGENTS, 'unknown'].map((a) => [
      a,
      Object.fromEntries(
        plan.horizons_days.map((h) => [
          h,
          { prs: 0, resolved: 0, positive: 0 },
        ]),
      ),
    ]),
  ),
});
const totals = newCounts(),
  groups = {},
  repos = [];
const derived = createWriteStream(join(out, name + '.pr-rows.jsonl.partial'), {
  mode: 0o600,
});
function landed(dir, records) {
  const shas = [
    ...new Set(records.filter((r) => !r.batched).map((r) => r.merge_sha)),
  ];
  if (shas.some((s) => !/^[0-9a-f]{40}$/.test(s))) throw Error('Invalid SHA');
  if (!shas.length) return new Map();
  const parts = execFileSync(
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
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    },
  ).split('\0');
  const map = new Map();
  for (let i = 0; i < parts.length - 1; i += 2) map.set(parts[i], parts[i + 1]);
  if (shas.some((s) => !map.has(s))) throw Error('Missing landing history');
  return map;
}
for (const { repo, selection } of plan.repos) {
  if (selectedRepos.length && !selectedRepos.includes(repo)) continue;
  const slug = repo.replace('/', '__');
  const dir = join(snapshot, 'corpus', slug);
  const jobDir = join(snapshot, 'jobs', slug);
  if (
    !existsSync(join(jobDir, 'target.json')) ||
    JSON.parse(readFileSync(join(jobDir, 'target.json'))).exit !== 0
  ) {
    repos.push({ repo, selection, complete: false });
    continue;
  }
  const files = [
    'prs.jsonl',
    'features.jsonl.gz',
    's2.jsonl.gz',
    'corrective.cr-0.2.0.jsonl.gz',
  ];
  const content = Object.fromEntries(
    files.map((f) => [f, hash(readFileSync(join(dir, f)))]),
  );
  const records = readRecords(dir);
  const index = new Map(records.map((r) => [r.pr_number, r]));
  const featureRows = rows(join(dir, 'features.jsonl.gz'));
  const features = new Map(featureRows.map((r) => [r.pr_number, r]));
  const corrections = rows(join(dir, 'corrective.cr-0.2.0.jsonl.gz'));
  if (
    corrections.some(
      (r) =>
        r.envelope.definition_version !== 'cr-0.2.0' ||
        Date.parse(r.envelope.as_of) !== Date.parse(plan.as_of),
    )
  )
    throw Error('Label provenance mismatch');
  const labels = new Map(
    corrections.map((r) => [`${number(r)}:${r.horizon_days}`, r]),
  );
  if (
    labels.size !== corrections.length ||
    labels.size !== records.length * plan.horizons_days.length ||
    index.size !== records.length ||
    features.size !== featureRows.length
  )
    throw Error('Incomplete or duplicate cohort identity');
  const s2Path = join(dir, 's2.jsonl.gz');
  let baseCount = 0;
  const checkedBaseLabels = new Set();
  for (const row of readGzipJsonlMembers(s2Path)) {
    const key = `${number(row)}:${row.horizon_days}`;
    if (
      checkedBaseLabels.has(key) ||
      labels.get(key)?.base_label_hash !== canonicalHash(row)
    )
      throw Error('Corrective row does not match its S2 label');
    checkedBaseLabels.add(key);
    baseCount++;
  }
  if (baseCount !== labels.size) throw Error('Incomplete S2 label census');
  const landing = landed(dir, records);
  const details = newCounts();
  const group = (groups[selection] ??= newCounts());
  for (const chunk of chunkNumbers([...index.keys()])) {
    const { evidence } = loadEvidenceChunk(dir, chunk);
    for (const n of chunk) {
      const r = index.get(n),
        e = evidence.get(n),
        f = features.get(n);
      const asOf = r.merged_at;
      if (
        !f ||
        f.merge_sha !== r.merge_sha ||
        Date.parse(f.as_of) !== Date.parse(asOf)
      )
        throw Error('Feature identity mismatch');
      if (e?.merged_at && Date.parse(e.merged_at) !== Date.parse(asOf))
        throw Error('Evidence identity mismatch');
      // Batch corpus captures store complete evidence and timeline in separate files
      // without the strict single-PR helper's history_complete flags.
      const title =
        e && !e.renames.some((event) => !event.from || !event.to)
          ? titleAt(e, asOf)
          : null;
      const body = e ? bodyAt(e, asOf) : null;
      const safeTitle =
        typeof title === 'string' &&
        f.features['feature.content.title_sha256'] === hash(title)
          ? title
          : null;
      const safeBody =
        typeof body === 'string' &&
        f.features['feature.content.body_sha256'] === hash(body)
          ? body
          : null;
      const knownDiff =
        typeof f.features['feature.content.diff_sha256'] === 'string';
      const a = attributePublicAgent({
        authorLogin: r.author_login,
        authorType: r.author_type,
        headRef: e?.head_ref ?? null,
        headSha: r.head_sha,
        title: safeTitle,
        body: safeBody,
        labels: e ? (labelsAt(e, asOf) ?? []) : [],
        commits:
          e?.commits.map((c) => ({
            message: c.message,
            authorEmail: c.author_email,
            authorLogin: c.author_login,
          })) ?? [],
        landingMessage: r.batched ? null : (landing.get(r.merge_sha) ?? null),
      });
      const dependencyBot =
        f.features['segment.author.dependency_bot'] === true;
      const bot = f.features['feature.author.is_bot'] === true;
      const primary = !dependencyBot && !bot;
      const leaderboardAgent = dependencyBot ? null : a.agent;
      const outcomes = {};
      for (const t of [totals, group, details]) {
        t.prs++;
        if (primary) t.primary++;
        if (leaderboardAgent) t.named++;
        if (a.model) t.explicit_model++;
        if (safeTitle === null) t.no_text.title++;
        if (safeBody === null) t.no_text.body++;
        if (!knownDiff) t.no_text.diff++;
        if (!e) t.capture_misses++;
      }
      for (const h of plan.horizons_days) {
        const canResolve =
          (Date.parse(plan.as_of) - Date.parse(asOf)) / 86400000 >= h;
        const label = labels.get(`${n}:${h}`);
        if (!canResolve && label?.corrective != null)
          throw Error('Immature label resolved');
        const result = canResolve ? (label?.corrective ?? null) : null;
        outcomes[h] = {
          corrective: result,
          status: !canResolve
            ? 'immature'
            : result === null
              ? 'unresolved'
              : 'resolved',
        };
        for (const t of [totals, group, details]) {
          const c = t.horizons[h],
            s = t.agents[leaderboardAgent ?? 'unknown'][h];
          if (canResolve) c.mature++;
          else c.immature++;
          if (canResolve && result === null) c.unresolved++;
          s.prs++;
          if (result !== null) {
            c.resolved++;
            s.resolved++;
            if (result) {
              c.positive++;
              s.positive++;
            }
          }
        }
      }
      derived.write(
        JSON.stringify({
          repo,
          pr_number: n,
          merge_sha: r.merge_sha,
          base_sha: r.base_sha,
          merged_at: asOf,
          primary,
          dependency_bot: dependencyBot,
          bot,
          has_text: {
            title: safeTitle !== null,
            body: safeBody !== null,
            diff: knownDiff,
          },
          attribution: a,
          outcomes,
        }) + '\n',
      );
    }
  }
  const jobs = Object.fromEntries(
    readdirSync(jobDir)
      .filter((f) => f.endsWith('.json') && !f.endsWith('-manifest.json'))
      .map((f) => {
        const s = f.slice(0, -5);
        const data = JSON.parse(readFileSync(join(jobDir, f)));
        const callLog = join(jobDir, s + '.calls');
        const calls = existsSync(callLog)
          ? readFileSync(callLog, 'utf8').split('\n').filter(Boolean)
          : [];
        return [
          s,
          {
            ...data,
            github_graphql: calls.filter((a) => a === 'graphql').length,
            github_rest: calls.filter((a) => a === 'rest').length,
          },
        ];
      }),
  );
  repos.push({
    repo,
    selection,
    complete: true,
    counts: details,
    hashes: content,
    label_reuse: JSON.parse(readFileSync(join(dir, 's2.summary.json'))).reuse,
    fix_reuse: JSON.parse(readFileSync(join(dir, 'corrective.summary.json')))
      .fix_reuse,
    jobs,
  });
}
await new Promise((done, reject) => {
  derived.once('error', reject);
  derived.end(done);
});
renameSync(
  join(out, name + '.pr-rows.jsonl.partial'),
  join(out, name + '.pr-rows.jsonl'),
);
const summary = {
  snapshot: name,
  sdk_commit: plan.sdk_commit,
  manifest_sha256: hash(readFileSync(planFile)),
  attribution_version: PUBLIC_AGENT_ATTRIBUTION_VERSION,
  label_definition: plan.label_definition,
  as_of: plan.as_of,
  window: plan.window,
  totals,
  groups,
  repos,
};
writeFileSync(
  join(out, name + '.summary.json'),
  JSON.stringify(summary, null, 2) + '\n',
  { mode: 0o600 },
);
console.log(
  JSON.stringify({
    snapshot: name,
    complete: repos.filter((r) => r.complete).length,
    selected: repos.length,
    totals,
  }),
);
if (repos.some((repo) => !repo.complete)) process.exitCode = 3;
