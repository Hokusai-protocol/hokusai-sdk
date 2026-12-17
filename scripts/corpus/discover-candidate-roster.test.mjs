import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attributePublicAgent } from '../../packages/scan/dist/attribution/public-agents.js';
import { detectPr, selectRoster } from './discover-candidate-roster.mjs';

const window = { from: '2026-04-01', until: '2026-08-01' };
const repo = { branch: 'main' };
const pr = {
  number: 1,
  baseRefName: 'main',
  mergedAt: '2026-07-31T23:59:59Z',
  author: { login: 'helper', __typename: 'User' },
  title: 'Add an option',
  lastEditedAt: null,
};

test('uses the pinned detector and rejects the end boundary and non-default merges', () => {
  const copilot = { ...pr, author: { login: 'copilot-swe-agent', __typename: 'Bot' } };
  assert.deepEqual(detectPr(copilot, repo, window, attributePublicAgent), {
    number: 1, agent: 'github-copilot', signals: ['bot_account'],
  });
  assert.equal(detectPr({ ...copilot, mergedAt: '2026-08-01T00:00:00Z' }, repo, window, attributePublicAgent), null);
  assert.equal(detectPr({ ...copilot, baseRefName: 'release' }, repo, window, attributePublicAgent), null);
});

test('ignores post-merge edits, ordinary agent mentions, and conflicting named signals', () => {
  const cursor = { ...pr, body: '[Cursor session](https://cursor.com/agents/bc_test)' };
  assert.equal(detectPr(cursor, repo, window, attributePublicAgent).agent, 'cursor-background-agent');
  assert.equal(detectPr({ ...cursor, lastEditedAt: '2026-08-02T12:00:00Z' }, repo, window, attributePublicAgent).agent, null);
  assert.equal(detectPr({ ...pr, body: 'This release might integrate with Devin.' }, repo, window, attributePublicAgent).agent, null);
  assert.equal(detectPr({ ...cursor, author: { login: 'devin-ai-integration', __typename: 'Bot' } }, repo, window, attributePublicAgent).agent, null);
});

function candidate(name, language, named, merged, origins = [], disk_kib = 5) {
  return { repo: 'org/' + name, language, disk_kib, merged_prs: merged, named_prs: named, origins };
}

test('reserves an ordinary share by traffic and preserves the published anchors', () => {
  const repos = [
    candidate('anchor', 'Rust', 0, 500, ['published']),
    candidate('big-go', 'Go', 6, 1800, [], 500_000),
    candidate('busy-rust', 'Rust', 0, 1200),
    candidate('high-signal', 'TypeScript', 20, 1000, [], 100_000),
    candidate('other-signal', 'TypeScript', 16, 700),
    candidate('unmarked', 'Rust', 0, 900),
  ];
  const result = selectRoster(repos, 5, 2);
  assert.equal(result.length, 5);
  assert.deepEqual(
    result.filter(({ selection }) => selection === 'ordinary_traffic').map(({ repo }) => repo),
    ['org/big-go', 'org/busy-rust'],
  );
  assert.deepEqual(result.filter(({ selection }) => selection === 'agent_signals').map(({ repo }) => repo), ['org/high-signal', 'org/other-signal']);
  assert.equal(result.find(({ repo }) => repo === 'org/anchor').selection, 'published');
  const altered = repos.map((repo) => ({ ...repo, named_prs: 100 - repo.named_prs }));
  assert.deepEqual(selectRoster(altered, 5, 2).filter(({ selection }) => selection === 'ordinary_traffic').map(({ repo }) => repo), ['org/big-go', 'org/busy-rust']);
});

test('reports an undersized pool instead of filling agent slots with unverified repos', () => {
  const repos = [candidate('signal', 'Go', 2, 600), candidate('traffic', 'C', 0, 900), candidate('extra', 'C', 0, 750)];
  assert.equal(selectRoster(repos, 5, 1).length, 2);
});

test('keeps a low-volume signal for an agent missing from the pilot', () => {
  const repos = [
    ...Array.from({ length: 22 }, (_, i) => ({ ...candidate(`claude-${i}`, 'TypeScript', 30, 800), agent_signals: { 'claude-code': 30 } })),
    candidate('busy-zig', 'Zig', 0, 900),
    candidate('other-busy-zig', 'Zig', 0, 850),
    { ...candidate('jules-zig', 'Zig', 1, 600), agent_signals: { jules: 1 } },
  ];
  const result = selectRoster(repos, 20, 5);
  assert.equal(result.length, 20);
  assert.equal(result.find(({ repo }) => repo === 'org/jules-zig').selection, 'agent_signals');
});
