import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION,
  HORIZONS,
  deriveReportOutcome,
  type ArbiterSurvivalLabelV1,
} from '@hokusai/core';
import {
  SURVIVAL_LABELLER_VERSION,
  SURVIVAL_NORMALIZATION_VERSION,
  hasTaskRedispatch,
  isFollowupReference,
  type CrossReference,
  type SurvivalLabellerTarget,
} from '../survival-labeller.js';
import type { CorpusPrRecord } from './enumerate.js';
import {
  CROSS_REFERENCE_BATCH,
  crossReferenceCacheKey,
  toMergedPrRef,
  type LabelCorpusRepoDeps,
} from './label.js';

const sha256 = (input: string | Buffer): string =>
  createHash('sha256').update(input).digest('hex');

/** File commitments are streaming because historical S2 exports can exceed a GB. */
export function archiveFileHash(path: string): string {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const size = readSync(fd, buffer, 0, buffer.length, null);
      if (!size) break;
      hash.update(buffer.subarray(0, size));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

type ReuseReason =
  | 'archive_missing'
  | 'archive_invalid'
  | 'pr_changed'
  | 'label_missing'
  | 'label_unresolved'
  | 'versions_changed'
  | 'immature'
  | 'terminal_changed'
  | 'followup_changed_or_missing'
  | 'redispatch_changed';

type Target = Pick<
  SurvivalLabellerTarget,
  'owner' | 'repo' | 'integrationBranch'
>;
type SelectLabel = NonNullable<LabelCorpusRepoDeps['reuseLabel']>;

interface Archive {
  records: readonly CorpusPrRecord[];
  labels: Iterable<ArbiterSurvivalLabelV1>;
  refs: ReadonlyMap<number, readonly CrossReference[]>;
}

function matchesPR(record: CorpusPrRecord, other: CorpusPrRecord): boolean {
  // Old corpus records omit landed_sha for ordinary merges. This is the same
  // fallback used by toMergedPrRef, including the special case of rollup members.
  return (
    record.repo === other.repo &&
    record.pr_url === other.pr_url &&
    record.pr_number === other.pr_number &&
    record.base_sha === other.base_sha &&
    record.merge_sha === other.merge_sha &&
    (record.head_sha ?? record.merge_sha) ===
      (other.head_sha ?? other.merge_sha) &&
    (record.landed_sha ?? record.merge_sha) ===
      (other.landed_sha ?? other.merge_sha) &&
    Date.parse(record.merged_at) === Date.parse(other.merged_at)
  );
}

function materialized(row: ArbiterSurvivalLabelV1): boolean {
  const out = row.outcome;
  return (
    row.label_provenance === 'harvested' &&
    row.owner_correction === undefined &&
    Array.isArray(row.line_ranges) &&
    typeof out?.survived === 'boolean' &&
    typeof out.reverted === 'boolean' &&
    typeof out.followup === 'boolean' &&
    typeof out.survival_ratio === 'number' &&
    Number.isFinite(out.survival_ratio) &&
    out.survival_ratio >= 0 &&
    out.survival_ratio <= 1 &&
    Array.isArray(out.reason_codes) &&
    out.reason_codes.length > 0 &&
    out.report_outcome === deriveReportOutcome(out)
  );
}

/** Compare the inputs that the deterministic S2 labeller actually reads at this horizon. */
export function planLabelReuse(
  target: Target,
  asOf: Date,
  current: readonly CorpusPrRecord[],
  refs: ReadonlyMap<number, readonly CrossReference[]>,
  archive?: Archive,
  unavailable: 'archive_missing' | 'archive_invalid' = 'archive_missing',
): {
  select: SelectLabel;
  stats: {
    reused: number;
    archive_computed_at_min: string | null;
    archive_computed_at_max: string | null;
    recompute: Partial<Record<ReuseReason, number>>;
  };
} {
  const stats = {
    reused: 0,
    archive_computed_at_min: null as string | null,
    archive_computed_at_max: null as string | null,
    recompute: {} as Partial<Record<ReuseReason, number>>,
  };
  const reject = (reason: ReuseReason): undefined => {
    stats.recompute[reason] = (stats.recompute[reason] ?? 0) + 1;
    return undefined;
  };
  const fresh = new Map(current.map((row) => [row.pr_url, row]));
  const old = new Map(archive?.records.map((row) => [row.pr_url, row]));
  const prior = new Map(
    archive?.records.map((row) => [row.pr_number, toMergedPrRef(row)]),
  );
  const cohort = [...prior.values()];
  const candidates = new Map<string, ArbiterSurvivalLabelV1 | undefined>();
  const key = (url: string, horizon: number) => `${url}|${horizon}`;
  for (const row of archive?.labels ?? []) {
    if (!row || !fresh.has(row.prUrl) || !HORIZONS.includes(row.horizon_days))
      continue;
    const k = key(row.prUrl, row.horizon_days);
    // A committed corpus writes a single label per PR × horizon.
    candidates.set(k, candidates.has(k) ? undefined : row);
  }
  const reusedLabel: SelectLabel = (pr, horizon, terminal, all) => {
    if (!archive) return reject(unavailable);
    const original = old.get(pr.prUrl);
    const currentRecord = fresh.get(pr.prUrl);
    if (!original || !currentRecord || !matchesPR(original, currentRecord))
      return reject('pr_changed');
    const row = candidates.get(key(pr.prUrl, horizon));
    if (!row?.envelope) return reject('label_missing');
    const envelope = row.envelope;
    if (
      row.schema_version !== ARBITER_SURVIVAL_LABEL_SCHEMA_VERSION ||
      envelope.schema_version !== row.schema_version ||
      envelope.labeller_version !== SURVIVAL_LABELLER_VERSION ||
      envelope.normalization_version !== SURVIVAL_NORMALIZATION_VERSION ||
      envelope.integration_mode !== 'direct' ||
      envelope.integration_branch !== target.integrationBranch ||
      envelope.merge_sha !== pr.mergeSha ||
      envelope.pr_head_sha !== pr.headSha
    )
      return reject('versions_changed');
    const cutoff = pr.mergedAtEpoch + horizon * 86_400;
    const computed = Date.parse(envelope.computed_at);
    if (
      !Number.isFinite(computed) ||
      cutoff * 1000 > Math.min(asOf.getTime(), computed)
    )
      return reject('immature');
    if (!materialized(row)) return reject('label_unresolved');
    if (terminal === null || envelope.horizon_terminal_sha !== terminal)
      return reject('terminal_changed');

    const oldRefs = archive.refs.get(pr.prNumber);
    const newRefs = refs.get(pr.prNumber);
    const hasFollowup = (items: readonly CrossReference[]) =>
      items.some(
        (ref) =>
          ref.createdAtEpoch > pr.mergedAtEpoch &&
          ref.createdAtEpoch <= cutoff &&
          isFollowupReference(ref, target),
      );
    const archivedFollowup =
      row.outcome.reason_codes.includes('linked_issue_or_pr');
    if (
      !oldRefs ||
      !newRefs ||
      hasFollowup(oldRefs) !== archivedFollowup ||
      hasFollowup(newRefs) !== archivedFollowup
    ) {
      return reject('followup_changed_or_missing');
    }
    const archivedRedispatch =
      row.outcome.reason_codes.includes('task_redispatch');
    if (
      hasTaskRedispatch(prior.get(pr.prNumber)!, cohort, cutoff) !==
        archivedRedispatch ||
      hasTaskRedispatch(pr, all, cutoff) !== archivedRedispatch
    )
      return reject('redispatch_changed');

    stats.reused++;
    const time = new Date(computed).toISOString();
    if (
      stats.archive_computed_at_min === null ||
      time < stats.archive_computed_at_min
    )
      stats.archive_computed_at_min = time;
    if (
      stats.archive_computed_at_max === null ||
      time > stats.archive_computed_at_max
    )
      stats.archive_computed_at_max = time;
    return row;
  };
  return { select: reusedLabel, stats };
}

function validReferences(items: unknown): items is CrossReference[] {
  return (
    Array.isArray(items) &&
    items.every((ref: unknown) => {
      if (typeof ref !== 'object' || ref === null) return false;
      const item = ref as Partial<CrossReference>;
      return (
        Number.isFinite(item.createdAtEpoch) &&
        typeof item.url === 'string' &&
        [
          item.sourceAuthorLogin,
          item.sourceAuthorType,
          item.sourceBaseRef,
        ].every((field) => field === null || typeof field === 'string')
      );
    })
  );
}

export function readLabelArchive(
  dir: string,
  repo: string,
  branch: string,
  current: readonly CorpusPrRecord[],
  readLabels: (path: string) => Iterable<ArbiterSurvivalLabelV1>,
):
  | {
      archive: Archive;
      source: {
        prs_sha256: string;
        s2_sha256: string;
        cross_references_sha256: string;
      };
    }
  | undefined {
  const enumPath = join(dir, 'enumeration.json');
  const prsPath = join(dir, 'prs.jsonl');
  const labelPath = join(dir, 's2.jsonl.gz');
  const summaryPath = join(dir, 's2.summary.json');
  if (![enumPath, prsPath, labelPath, summaryPath].every(existsSync))
    return undefined;
  const enumeration = JSON.parse(readFileSync(enumPath, 'utf8')) as {
    repo: string;
    branch: string;
    prs: number;
  };
  const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as {
    repo: string;
    prs: number;
    rows: number;
    failed_prs: number;
    prs_sha256?: string;
    s2_sha256?: string;
  };
  if (
    enumeration.repo !== repo ||
    enumeration.branch !== branch ||
    summary.repo !== repo ||
    summary.prs !== enumeration.prs ||
    !Number.isSafeInteger(summary.rows) ||
    summary.rows < 0 ||
    summary.rows > summary.prs * HORIZONS.length
  ) {
    throw new Error(
      'Archive does not describe a complete S2 run on this branch',
    );
  }
  const bytes = readFileSync(prsPath);
  const prsSha = sha256(bytes);
  const labelSha = archiveFileHash(labelPath);
  if (
    (summary.prs_sha256 !== undefined && prsSha !== summary.prs_sha256) ||
    (summary.s2_sha256 !== undefined && labelSha !== summary.s2_sha256)
  )
    throw new Error('Archive file checksum changed');
  const records = bytes
    .toString('utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as CorpusPrRecord);
  if (
    records.length !== enumeration.prs ||
    new Set(records.map((r) => r.pr_number)).size !== records.length ||
    records.some((r) => r.repo !== repo)
  )
    throw new Error('Archive PR enumeration changed');
  const wanted = new Set(current.map((r) => r.pr_number));
  const refs = new Map<number, CrossReference[]>();
  const refsHash = createHash('sha256');
  for (let i = 0; i < records.length; i += CROSS_REFERENCE_BATCH) {
    const batch = records
      .slice(i, i + CROSS_REFERENCE_BATCH)
      .map((r) => r.pr_number);
    if (!batch.some((number) => wanted.has(number))) continue;
    const cacheKey = crossReferenceCacheKey(batch);
    const path = join(dir, 'graphql', sha256(cacheKey).slice(0, 32) + '.json');
    if (!existsSync(path)) continue;
    const raw = readFileSync(path);
    const rows = JSON.parse(raw.toString('utf8')) as [number, unknown][];
    if (
      !Array.isArray(rows) ||
      rows.length !== batch.length ||
      rows.some(
        (entry, k) =>
          !Array.isArray(entry) ||
          entry[0] !== batch[k] ||
          !validReferences(entry[1]),
      )
    )
      continue;
    refsHash.update(cacheKey).update(raw);
    for (const [number, list] of rows)
      if (wanted.has(number) && validReferences(list)) refs.set(number, list);
  }
  const urls = new Set(current.map((r) => r.pr_url));
  const labels: ArbiterSurvivalLabelV1[] = [];
  let count = 0;
  for (const row of readLabels(labelPath)) {
    count++;
    if (row && urls.has(row.prUrl)) labels.push(row);
  }
  if (count !== summary.rows) throw new Error('Archive S2 row count changed');
  return {
    archive: { records, labels, refs },
    source: {
      prs_sha256: prsSha,
      s2_sha256: labelSha,
      cross_references_sha256: refsHash.digest('hex'),
    },
  };
}
