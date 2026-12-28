import { createHash } from 'node:crypto';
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
import {
  ATTRIBUTED_AGENTS,
  PUBLIC_AGENT_ATTRIBUTION_VERSION,
} from '../../packages/scan/dist/attribution/public-agents.js';
import { measureCorpusRepo } from '../../packages/scan/dist/corpus/pr-measure.js';

// Read blobless clones offline: never fetch a missing object.
process.env.GIT_NO_LAZY_FETCH = '1';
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
    [...ATTRIBUTED_AGENTS, 'unknown'].map((a) => [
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
  const details = newCounts();
  const group = (groups[selection] ??= newCounts());
  for (const m of measureCorpusRepo({
    repoDir: dir,
    asOf: plan.as_of,
    horizons: plan.horizons_days,
  })) {
    const a = m.attribution,
      leaderboardAgent = m.leaderboard_agent;
    for (const t of [totals, group, details]) {
      t.prs++;
      if (m.primary) t.primary++;
      if (leaderboardAgent) t.named++;
      if (a.model) t.explicit_model++;
      if (!m.has_text.title) t.no_text.title++;
      if (!m.has_text.body) t.no_text.body++;
      if (!m.has_text.diff) t.no_text.diff++;
      if (!m.captured) t.capture_misses++;
    }
    for (const h of plan.horizons_days) {
      const { status, corrective: result } = m.outcomes[h];
      for (const t of [totals, group, details]) {
        const c = t.horizons[h],
          s = t.agents[leaderboardAgent ?? 'unknown'][h];
        if (status === 'immature') c.immature++;
        else c.mature++;
        if (status === 'unresolved') c.unresolved++;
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
        pr_number: m.pr_number,
        merge_sha: m.merge_sha,
        base_sha: m.base_sha,
        merged_at: m.merged_at,
        primary: m.primary,
        dependency_bot: m.dependency_bot,
        bot: m.bot,
        has_text: m.has_text,
        attribution: a,
        outcomes: m.outcomes,
      }) + '\n',
    );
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
