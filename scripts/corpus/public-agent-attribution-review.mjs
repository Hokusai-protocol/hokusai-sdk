#!/usr/bin/env node
/** Compare independently returned labels with the versioned named-agent predictions. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PUBLIC_AGENTS } from '../../packages/scan/dist/attribution/public-agents.js';
import { wilson } from './attribution-review-analysis.mjs';

const verdicts = ['direct', 'inherited', 'ambiguous', 'no_evidence'];
const validSources = ['cohort', 'external_bot_account'];
const read = (file) =>
  readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

export function scorePublicAgentReview(key, labels) {
  const returned = new Map(labels.map((row) => [row.id, row]));
  if (
    labels.length !== returned.size ||
    key.length !== labels.length ||
    new Set(key.map((row) => row.id)).size !== key.length
  ) {
    throw new Error(
      'Review key and returned labels must contain the same unique IDs',
    );
  }
  const counts = new Map();
  for (const { id, agent, source = 'cohort' } of key) {
    const label = returned.get(id);
    if (!PUBLIC_AGENTS.includes(agent) || !validSources.includes(source)) {
      throw new Error('Unexpected agent or source in review key');
    }
    if (
      !label?.reviewer?.trim() ||
      !verdicts.includes(label.verdict) ||
      (!PUBLIC_AGENTS.includes(label.agent) &&
        label.agent !== 'other' &&
        label.agent !== null) ||
      (label.verdict === 'direct' && !label.agent)
    ) {
      throw new Error('Review has missing or invalid labels');
    }
    const group = `${agent}:${source}`;
    const row = counts.get(group) ?? {
      agent,
      source,
      reviewed: 0,
      confirmed: 0,
      ambiguous: 0,
      inherited: 0,
    };
    row.reviewed++;
    if (label.verdict === 'direct' && label.agent === agent) row.confirmed++;
    if (label.verdict === 'ambiguous') row.ambiguous++;
    if (label.verdict === 'inherited') row.inherited++;
    counts.set(group, row);
  }
  return [...counts.values()]
    .sort(
      (a, b) =>
        a.agent.localeCompare(b.agent) || a.source.localeCompare(b.source),
    )
    .map((row) => ({
      ...row,
      precision: row.confirmed / row.reviewed,
      // Search top-ups are a targeted case review, not a cohort sample.
      wilson95:
        row.source === 'cohort' ? wilson(row.confirmed, row.reviewed) : null,
    }));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values } = parseArgs({
    options: { key: { type: 'string' }, labels: { type: 'string' } },
  });
  if (!values.key || !values.labels)
    throw new Error(
      'Usage: public-agent-attribution-review.mjs --key FILE --labels FILE',
    );
  process.stdout.write(
    JSON.stringify(
      scorePublicAgentReview(read(values.key), read(values.labels)),
      null,
      2,
    ) + '\n',
  );
}
