import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildHorizonTerminalIndex,
  lookupHorizonTerminal,
  type GitRunner,
  type HorizonTerminalIndex,
} from '../survival-labeller.js';
import type { CorpusPrRecord } from './enumerate.js';

const VERSION = 'corpus-fix-evidence/1.0.0';

interface FixCapture {
  schema_version: typeof VERSION;
  repo: string;
  branch: string;
  default_branch_names: string[];
  from: string;
  until: string;
  before_from: string | null;
  before_until: string | null;
  records: number;
  sha256: string;
}

interface Source {
  dir: string;
  /** Required for archives that predate the snapshot receipt. */
  runGit: GitRunner;
}

interface FixInput {
  repo: string;
  branch: string;
  defaultBranchNames: readonly string[];
  from: Date;
  until: Date;
  destination: string;
  runGit: GitRunner;
  archive?: Source;
  enumerate: (from: Date, until: Date) => CorpusPrRecord[];
}

type Rejection =
  | 'missing_archive'
  | 'invalid_archive'
  | 'incompatible_branch'
  | 'incompatible_history'
  | 'uncovered_window';

const digest = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');
const boundary = (index: HorizonTerminalIndex, time: number): string | null =>
  lookupHorizonTerminal(index, Math.ceil(time / 1000) - 1);

function readJSON<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

function atomicWrite(path: string, data: Buffer | string): void {
  const pending = `${path}.${randomBytes(6).toString('hex')}.partial`;
  writeFileSync(pending, data, { mode: 0o600 });
  renameSync(pending, path);
}

interface Covered {
  from: number;
  until: number;
  records: CorpusPrRecord[];
  source_sha256: string;
  source_capture_until: string;
  source_history_sha: string | null;
}

function readCovered(
  input: FixInput,
  current: HorizonTerminalIndex,
  source: Source,
  legacyAllowed: boolean,
): Covered | Rejection {
  const file = join(source.dir, 'fix-prs.jsonl');
  const receiptPath = join(source.dir, 'fix-prs.manifest.json');
  if (!existsSync(file)) return 'missing_archive';
  const bytes = readFileSync(file);
  const hash = digest(bytes);
  const names = [...new Set(input.defaultBranchNames)].sort();
  let from: number;
  let until: number;
  let count: number;
  let beforeUntil: string | null;
  let legacy: HorizonTerminalIndex | undefined;
  if (existsSync(receiptPath)) {
    const receipt = readJSON<FixCapture>(receiptPath);
    if (
      receipt.schema_version !== VERSION ||
      receipt.repo !== input.repo ||
      receipt.sha256 !== hash
    )
      return 'invalid_archive';
    if (
      receipt.branch !== input.branch ||
      JSON.stringify(receipt.default_branch_names) !== JSON.stringify(names)
    )
      return 'incompatible_branch';
    from = Date.parse(receipt.from);
    until = Date.parse(receipt.until);
    count = receipt.records;
    beforeUntil = receipt.before_until;
    // A matching end commit pins all earlier first-parent history. Check both
    // endpoints so an advanced cutoff can safely append only the missing range.
    if (
      !beforeUntil ||
      beforeUntil !== boundary(current, until) ||
      receipt.before_from !== boundary(current, from)
    )
      return 'incompatible_history';
  } else {
    if (!legacyAllowed) return 'missing_archive';
    const enumeration = readJSON<{
      repo: string;
      branch: string;
      window: { until: string };
      prs: number;
    }>(join(source.dir, 'enumeration.json'));
    const summary = readJSON<{
      repo: string;
      as_of: string;
      originals: number;
      later_prs: number;
      failed_pairs: number;
      szz: { failed: number };
    }>(join(source.dir, 'corrective.summary.json'));
    if (
      enumeration.repo !== input.repo ||
      summary.repo !== input.repo ||
      summary.originals !== enumeration.prs ||
      summary.failed_pairs !== 0 ||
      summary.szz?.failed !== 0
    )
      return 'invalid_archive';
    if (enumeration.branch !== input.branch || names.length !== 1)
      return 'incompatible_branch';
    from = Date.parse(enumeration.window.until);
    until = Date.parse(summary.as_of);
    count = summary.later_prs;
    legacy =
      buildHorizonTerminalIndex({ runGit: source.runGit }, input.branch) ??
      undefined;
    if (!legacy) return 'incompatible_history';
    beforeUntil = null;
  }

  if (
    !Number.isFinite(from) ||
    !Number.isFinite(until) ||
    from >= until ||
    !Number.isSafeInteger(count) ||
    count < 0
  )
    return 'invalid_archive';
  const rows = bytes
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CorpusPrRecord);
  if (
    rows.length !== count ||
    new Set(rows.map((r) => r.pr_number)).size !== rows.length
  )
    return 'invalid_archive';
  if (
    rows.some((r) => {
      const time = Date.parse(r.merged_at);
      return (
        r.repo !== input.repo ||
        !Number.isFinite(time) ||
        time < from ||
        time >= until ||
        !Number.isSafeInteger(r.pr_number) ||
        r.pr_number < 1 ||
        typeof r.title !== 'string' ||
        typeof r.body !== 'string' ||
        !Array.isArray(r.labels) ||
        !Array.isArray(r.closing_issues) ||
        !/^[0-9a-f]{40}$/.test(r.merge_sha) ||
        !/^[0-9a-f]{40}$/.test(r.base_sha)
      );
    })
  )
    return 'invalid_archive';

  if (legacy) {
    // Older reruns could advance the summary's cutoff without refreshing the
    // raw file. Re-enumerate from the last observed day when extending it.
    const lastObserved = rows.reduce(
      (latest, row) => Math.max(latest, Date.parse(row.merged_at)),
      -Infinity,
    );
    const dayMs = 86_400_000;
    until = Math.min(until, Math.floor(lastObserved / dayMs) * dayMs);
    if (until <= from) return 'uncovered_window';
    beforeUntil = boundary(legacy, until);
  }
  const start = Math.max(from, input.from.getTime());
  const end = Math.min(until, input.until.getTime());
  if (start >= end) return 'uncovered_window';
  if (legacy) {
    const tip = boundary(legacy, end);
    if (
      !tip ||
      tip !== boundary(current, end) ||
      boundary(legacy, start) !== boundary(current, start)
    )
      return 'incompatible_history';
  }

  const selected = rows.filter((r) => {
    const time = Date.parse(r.merged_at);
    return time >= start && time < end;
  });
  const landings = new Set(current.shas);
  if (selected.some((r) => !landings.has(r.landed_sha ?? r.merge_sha)))
    return 'incompatible_history';
  return {
    from: start,
    until: end,
    records: selected,
    source_sha256: hash,
    source_capture_until: new Date(until).toISOString(),
    source_history_sha: beforeUntil,
  };
}

export function resolveFixEvidence(input: FixInput): {
  records: CorpusPrRecord[];
  reuse: {
    reused: number;
    enumerated: number;
    source?: Omit<Covered, 'records'>;
    rejections: Rejection[];
    enumerated_windows: { from: string; until: string }[];
  };
} {
  const empty = {
    records: [],
    reuse: { reused: 0, enumerated: 0, rejections: [], enumerated_windows: [] },
  };
  if (input.from >= input.until) return empty;

  const index = buildHorizonTerminalIndex(
    { runGit: input.runGit },
    input.branch,
  );
  const rejections: Rejection[] = [];
  let covered: Covered | undefined;
  if (index) {
    const local = { dir: input.destination, runGit: input.runGit };
    for (const source of [local, input.archive]) {
      if (!source) continue;
      let result: Covered | Rejection;
      try {
        result = readCovered(input, index, source, source !== local);
      } catch {
        result = 'invalid_archive';
      }
      if (typeof result === 'string') rejections.push(result);
      else if (
        !covered ||
        result.until - result.from > covered.until - covered.from
      )
        covered = result;
      if (
        covered?.from === input.from.getTime() &&
        covered.until === input.until.getTime()
      )
        break;
    }
  } else rejections.push('incompatible_history');

  const windows: [number, number][] = covered
    ? [
        [input.from.getTime(), covered.from],
        [covered.until, input.until.getTime()],
      ]
    : [[input.from.getTime(), input.until.getTime()]];
  const enumeratedWindows = windows
    .filter(([a, b]) => a < b)
    .map(([a, b]) => ({ from: new Date(a), until: new Date(b) }));
  const computed = enumeratedWindows.flatMap(({ from, until }) =>
    input.enumerate(from, until),
  );
  const records = [...(covered?.records ?? []), ...computed].sort(
    (a, b) =>
      a.merged_at.localeCompare(b.merged_at) || a.pr_number - b.pr_number,
  );
  if (new Set(records.map((r) => r.pr_number)).size !== records.length)
    throw new Error('Fix evidence has duplicate PRs across capture windows');

  const bytes = Buffer.from(
    records.map((row) => JSON.stringify(row) + '\n').join(''),
  );
  const receipt: FixCapture = {
    schema_version: VERSION,
    repo: input.repo,
    branch: input.branch,
    default_branch_names: [...new Set(input.defaultBranchNames)].sort(),
    from: input.from.toISOString(),
    until: input.until.toISOString(),
    before_from: index ? boundary(index, input.from.getTime()) : null,
    before_until: index ? boundary(index, input.until.getTime()) : null,
    records: records.length,
    sha256: digest(bytes),
  };
  atomicWrite(join(input.destination, 'fix-prs.jsonl'), bytes);
  atomicWrite(
    join(input.destination, 'fix-prs.manifest.json'),
    JSON.stringify(receipt, null, 2) + '\n',
  );

  const source = covered && {
    from: covered.from,
    until: covered.until,
    source_sha256: covered.source_sha256,
    source_capture_until: covered.source_capture_until,
    source_history_sha: covered.source_history_sha,
  };
  return {
    records,
    reuse: {
      reused: covered?.records.length ?? 0,
      enumerated: computed.length,
      ...(source ? { source } : {}),
      rejections,
      enumerated_windows: enumeratedWindows.map(({ from, until }) => ({
        from: from.toISOString(),
        until: until.toISOString(),
      })),
    },
  };
}
