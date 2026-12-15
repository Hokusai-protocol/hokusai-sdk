import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  compareRepo,
  datasetPrs,
  parseCsv,
  reportPrs,
} from './check-report-parity.mjs';

const target = (status, positive) => [
  { target: 'cr-0.2.0', horizon_days: 30, status, positive },
];
const pr = (n, agent, bot, dep, status, positive, name = null) => ({
  attribution: { harness: { id: name } },
  pr_number: n,
  agent_at_merge: agent,
  author_is_bot: bot,
  dependency_bot: dep,
  targets: target(status, positive),
});

test('parses quoted CSV fields', () => {
  assert.deepEqual(parseCsv('a,b\n"x,y",2\n'), [{ a: 'x,y', b: '2' }]);
});

test('rebuilds eligible_30 from a report the way the dataset does', () => {
  const prs = reportPrs({
    prs: [
      pr(1, 'agent', false, false, 'mature', true),
      pr(2, 'not_agent_signal', false, false, 'mature', false),
      pr(3, 'not_agent_signal', true, false, 'mature', false), // unmarked bot
      pr(4, 'agent', true, false, 'mature', false), // agent bot account
      pr(5, 'not_agent_signal', true, true, 'mature', false), // dependency bot
      pr(6, 'unknown', false, false, 'missing', null), // unresolved
      {
        ...pr(7, 'agent', false, false, 'mature', false),
        author_is_bot: undefined,
      }, // old payload
    ],
  });
  assert.deepEqual(
    [...prs].filter(([, p]) => p.eligible).map(([n]) => n),
    [1, 2, 4],
  );
});

test('compares rates and lists mismatched PRs', () => {
  const dataset = datasetPrs(
    parseCsv(
      'repo,pr_number,agent,in_window,eligible_30,rework_30\n' +
        'a/b,1,codex,true,true,true\n' +
        'a/b,2,,true,true,false\n' +
        'a/b,9,,false,false,false\n',
    ),
  ).get('a/b');
  const same = reportPrs({
    prs: [
      pr(1, 'agent', false, false, 'mature', true, 'codex'),
      pr(2, 'not_agent_signal', false, false, 'mature', false),
    ],
  });
  assert.equal(compareRepo('a/b', same, dataset, 0.5).ok, true);
  const off = reportPrs({
    prs: [
      pr(1, 'unknown', false, false, 'mature', true),
      pr(2, 'not_agent_signal', false, false, 'mature', false),
    ],
  });
  const result = compareRepo('a/b', off, dataset, 0.5);
  assert.equal(result.ok, false);
  assert.equal(result.agent_gap, 50);
  assert.deepEqual(result.mismatches.agent.sample, [1]);
});

test('fails on a missing or wrong agent name, and on a name without an agent', () => {
  const dataset = datasetPrs(
    parseCsv(
      'repo,pr_number,agent,in_window,eligible_30,rework_30\n' +
        'a/b,1,codex,true,true,false\n' +
        'a/b,2,,true,true,false\n',
    ),
  ).get('a/b');
  const check = (first, second) =>
    compareRepo(
      'a/b',
      reportPrs({
        prs: [
          pr(1, 'agent', false, false, 'mature', false, first),
          pr(2, 'not_agent_signal', false, false, 'mature', false, second),
        ],
      }),
      dataset,
      0.5,
    );
  assert.equal(check('codex', null).ok, true);
  assert.deepEqual(check(null, null).mismatches.name.sample, [1]);
  assert.equal(check('claude-code', null).ok, false);
  const extra = check('codex', 'codex');
  assert.equal(extra.ok, false);
  assert.deepEqual(extra.mismatches.name_without_agent.sample, [2]);
});
