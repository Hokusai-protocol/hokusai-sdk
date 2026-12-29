/**
 * `hokusai-scan corpus-features` (HOK-3023). Steps, per repo:
 *   ci        CI results on PR heads, first because older results may be expiring
 *   evidence  timestamped reviews, body edits and commits
 *   timeline  label, rename and review-dismissal events, in batches small enough
 *             that GitHub does not silently truncate them (see feature-capture.ts)
 *   extract   features.jsonl.gz and features.summary.json, offline and deterministic
 *   manifest  the run manifest over every repo's features, to --out
 *
 * `feature-evidence/` holds raw text and stays local. Rows and summaries carry only
 * derived values and hashes. Summaries hold counts rather than per-column rates,
 * so publishing one says nothing about a sealed repo.
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { REWORK_RISK_FEATURE_MANIFEST_VERSION, validateFeatureColumns, validateFeatureManifest, REWORK_RISK_FEATURE_MANIFEST } from '@hokusai/core';
import type { CohortRepo } from './manifest.js';
import type { CorpusPrRecord, GraphqlRunner } from './enumerate.js';
import { CI_CAPTURE_FROM, captureRepo, captureRepoCi, chunkNumbers, readCapturedBatch, readCiBatches, type CiDeferralReason, type TimelineEvidence } from './feature-capture.js';
import { buildHistoryIndex, gitColumns, type HistoryIndex } from './feature-git.js';
import { MANIFEST_COLUMNS, extractPrFeatures, type CiEvidence, type FeatureRow, type PrEvidence } from './features.js';

export const FEATURE_STEPS = ['ci', 'evidence', 'timeline', 'extract', 'manifest'] as const;
export type FeatureStep = (typeof FEATURE_STEPS)[number];

export interface FeatureRunIO {
  writeStdout: (text: string) => void;
}

interface FeatureSummary {
  repo: string;
  manifest_version: string;
  prs: number;
  rows: number;
  failed_rows: number;
  rows_without_evidence: number;
  evidence_captured_from: string | null;
  evidence_captured_until: string | null;
  file: string;
  sha256: string;
  bytes: number;
  ci_capture?: CiCoverage;
}

interface CiCoverage {
  capture_from: string;
  eligible_prs: number;
  captured_prs: number;
  unavailable_prs: number;
  pending_prs: number;
  pending_batches: number;
  status: 'complete' | 'deferred' | 'incomplete';
  reason: CiDeferralReason | 'missing_capture' | null;
}

const ciNumbersFor = (records: readonly CorpusPrRecord[], from: string) => {
  const since = Date.parse(from);
  return records.filter((record) => Date.parse(record.merged_at) >= since).map((record) => record.pr_number);
};

const ciCensusHash = (batches: ReturnType<typeof readCiBatches>) =>
  createHash('sha256').update(JSON.stringify(batches.map(({ chunk }) => chunk))).digest('hex');

function writeCiReceipt(repoDir: string, coverage: CiCoverage, censusSha256: string): void {
  const path = join(repoDir, 'ci.summary.json');
  const pending = `${path}.${randomUUID()}.partial`;
  writeFileSync(pending, `${JSON.stringify({ coverage, census_sha256: censusSha256 }, null, 2)}\n`, { mode: 0o600 });
  renameSync(pending, path);
}

function ciCoverage(batches: ReturnType<typeof readCiBatches>, captureFrom: string, deferred: CiDeferralReason | null): CiCoverage {
  let eligible = 0;
  let unavailable = 0;
  let pending = 0;
  let pendingBatches = 0;
  for (const { chunk, completed } of batches) {
    eligible += chunk.length;
    unavailable += [...completed.values()].filter((item) => item.value === null).length;
    pending += chunk.length - completed.size;
    if (completed.size < chunk.length) pendingBatches++;
  }
  return {
    capture_from: captureFrom,
    eligible_prs: eligible,
    captured_prs: eligible - pending - unavailable,
    unavailable_prs: unavailable,
    pending_prs: pending,
    pending_batches: pendingBatches,
    status: pending === 0 ? 'complete' : deferred ? 'deferred' : 'incomplete',
    reason: pending === 0 ? null : deferred ?? 'missing_capture',
  };
}

export function readRecords(repoDir: string): CorpusPrRecord[] {
  // Features read titles and bodies from evidence at as_of, never from these current copies.
  return readFileSync(join(repoDir, 'prs.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => ({ ...(JSON.parse(line) as CorpusPrRecord), title: '', body: '' }));
}

/** Emails on the PR author's own commits. Null when the PR's commits are unknown. */
export function authorEmails(record: CorpusPrRecord, evidence: PrEvidence | null): string[] | null {
  if (!evidence) return null;
  const emails = evidence.commits.filter((commit) => commit.author_login !== null && commit.author_login === record.author_login && commit.author_email).map((commit) => commit.author_email!);
  return emails.length ? [...new Set(emails)] : null;
}

/**
 * One chunk's evidence with its timeline events. A PR with evidence but no captured
 * timeline gets null: its labels, title and review states at `as_of` are unknown.
 */
export function loadEvidenceChunk(repoDir: string, chunk: readonly number[], failOnCaptureError = false): { capturedAt: string | null; evidence: Map<number, PrEvidence | null> } {
  const batch = readCapturedBatch<PrEvidence>(repoDir, 'evidence', chunk);
  const out = new Map<number, PrEvidence | null>(chunk.map((number) => [number, null]));
  if (!batch) return { capturedAt: null, evidence: out };
  const timeline = readCapturedBatch<TimelineEvidence>(repoDir, 'timeline', chunk);
  if (!timeline) throw new Error(`no timeline capture for PRs ${chunk[0]}-${chunk.at(-1)}; run --step timeline first`);
  if (failOnCaptureError && [...batch.items, ...timeline.items].some((item) => item.error === 'capture_failed')) {
    throw new Error(`required evidence capture failed for PRs ${chunk[0]}-${chunk.at(-1)}; rerun --step evidence and --step timeline`);
  }
  const events = new Map(timeline.items.map((item) => [item.pr_number, item.value]));
  for (const item of batch.items) {
    const found = events.get(item.pr_number);
    if (!item.value || !found) continue;
    out.set(item.pr_number, { ...item.value, dismissals: found.dismissals, label_events: found.label_events, renames: found.renames });
  }
  return { capturedAt: batch.captured_at < timeline.captured_at ? batch.captured_at : timeline.captured_at, evidence: out };
}

export function landingMessage(record: CorpusPrRecord, index: HistoryIndex): string | null {
  return record.batched ? null : index.landingMessages.get(record.merge_sha) ?? null;
}

export function extractRepo(repo: string, repoDir: string, writeRows: (path: string, rows: readonly FeatureRow[]) => void, log: (line: string) => void, ciCaptureFrom: string = CI_CAPTURE_FROM): FeatureSummary {
  const manifestErrors = validateFeatureManifest(REWORK_RISK_FEATURE_MANIFEST);
  const columnErrors = validateFeatureColumns(MANIFEST_COLUMNS, { allowSegments: true });
  if (manifestErrors.length || columnErrors.length) throw new Error(`manifest failed validation: ${[...manifestErrors, ...columnErrors][0]!.message}`);

  const statsPath = join(repoDir, 'enumeration.json');
  if (!existsSync(statsPath)) throw new Error('not enumerated yet; run corpus-enumerate first');
  const { branch } = JSON.parse(readFileSync(statsPath, 'utf8')) as { branch: string };
  const records = readRecords(repoDir);
  const byNumber = new Map(records.map((record) => [record.pr_number, record]));
  const gitDir = join(repoDir, 'repo.git');

  log(`info: ${repo}: indexing history`);
  const index = buildHistoryIndex(gitDir, `refs/heads/${branch}`, join(repoDir, '.feature-index'), new Set(records.map((record) => record.merge_sha)));

  const ciBatches = readCiBatches(repoDir, ciNumbersFor(records, ciCaptureFrom));
  const ciReceiptPath = join(repoDir, 'ci.summary.json');
  const receipt = existsSync(ciReceiptPath) ? JSON.parse(readFileSync(ciReceiptPath, 'utf8')) as { coverage: CiCoverage; census_sha256: string } : null;
  const previousReason = receipt?.coverage.reason;
  const deferred = receipt && previousReason && previousReason !== 'missing_capture' && receipt.coverage.capture_from === ciCaptureFrom && receipt.census_sha256 === ciCensusHash(ciBatches)
    ? previousReason : null;
  const ci = new Map<number, CiEvidence>();
  for (const { completed } of ciBatches) {
    for (const item of completed.values()) if (item.value) ci.set(item.pr_number, item.value);
  }

  const rows: FeatureRow[] = [];
  let failed = 0;
  let withoutEvidence = 0;
  let capturedFrom: string | null = null;
  let capturedUntil: string | null = null;
  const chunks = chunkNumbers(records.map((record) => record.pr_number));
  chunks.forEach((chunk, position) => {
    const { capturedAt, evidence: items } = loadEvidenceChunk(repoDir, chunk, true);
    if (capturedAt) {
      if (!capturedFrom || capturedAt < capturedFrom) capturedFrom = capturedAt;
      if (!capturedUntil || capturedAt > capturedUntil) capturedUntil = capturedAt;
    }
    for (const number of chunk) {
      const record = byNumber.get(number)!;
      const evidence = items.get(number) ?? null;
      if (!evidence) withoutEvidence++;
      try {
        rows.push(extractPrFeatures({
          record,
          evidence,
          ci: ci.get(number) ?? null,
          landingMessage: landingMessage(record, index),
          git: gitColumns({ index, gitDir, record, authorEmails: authorEmails(record, evidence) }),
        }));
      } catch (error) {
        failed++;
        log(`warn: ${repo}: PR ${number}: ${(error as Error).message.slice(0, 160)}`);
      }
    }
    if (position % 200 === 0) log(`info: ${repo}: extracted ${rows.length}/${records.length}`);
  });

  const path = join(repoDir, 'features.jsonl.gz');
  writeRows(path, rows);
  const bytes = readFileSync(path);
  const summary: FeatureSummary = {
    repo,
    manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
    prs: records.length,
    rows: rows.length,
    failed_rows: failed,
    rows_without_evidence: withoutEvidence,
    evidence_captured_from: capturedFrom,
    evidence_captured_until: capturedUntil,
    file: 'features.jsonl.gz',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    ci_capture: ciCoverage(ciBatches, ciCaptureFrom, deferred),
  };
  writeFileSync(join(repoDir, 'features.summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

export function runCorpusFeatures(input: {
  step: FeatureStep;
  entries: readonly CohortRepo[];
  cacheRoot: string;
  cohortSha256: string;
  out?: string;
  /** Earliest merge whose CI is captured and read, as an ISO timestamp. Default: the corpus date. */
  ciCaptureFrom?: string;
  graphql: GraphqlRunner;
  writeRows: (path: string, rows: readonly FeatureRow[]) => void;
  io: FeatureRunIO;
  log: (line: string) => void;
}): { exitCode: number } {
  const { step, entries, cacheRoot, io, log } = input;
  const ciCaptureFrom = input.ciCaptureFrom ?? CI_CAPTURE_FROM;
  const repoDirOf = (repo: string) => join(cacheRoot, repo.replace('/', '__'));

  if (step === 'manifest') {
    const missing = entries.filter((entry) => !existsSync(join(repoDirOf(entry.repo), 'features.summary.json'))).map((entry) => entry.repo);
    if (missing.length) {
      log(`error: no features yet for ${missing.length} repos`);
      return { exitCode: 3 };
    }
    const repos = entries.map((entry) => JSON.parse(readFileSync(join(repoDirOf(entry.repo), 'features.summary.json'), 'utf8')) as FeatureSummary);
    const manifest = {
      issue: 'HOK-3023',
      manifest_version: REWORK_RISK_FEATURE_MANIFEST_VERSION,
      cohort_manifest_sha256: input.cohortSha256,
      totals: {
        repos: repos.length,
        prs: repos.reduce((sum, repo) => sum + repo.prs, 0),
        rows: repos.reduce((sum, repo) => sum + repo.rows, 0),
        failed_rows: repos.reduce((sum, repo) => sum + repo.failed_rows, 0),
        rows_without_evidence: repos.reduce((sum, repo) => sum + repo.rows_without_evidence, 0),
      },
      repos,
    };
    mkdirSync(dirname(input.out!), { recursive: true });
    writeFileSync(input.out!, `${JSON.stringify(manifest, null, 2)}\n`);
    io.writeStdout(`${JSON.stringify(manifest.totals)}\n`);
    return { exitCode: 0 };
  }

  let failures = 0;
  let skipCi: CiDeferralReason | null = null;
  const ciReports: ({ repo: string; ci_capture: CiCoverage } | { repo: string; error: 'capture_failed' })[] = [];
  for (const entry of entries) {
    const repoDir = repoDirOf(entry.repo);
    try {
      if (step === 'extract') {
        const summary = extractRepo(entry.repo, repoDir, input.writeRows, log, ciCaptureFrom);
        io.writeStdout(`${JSON.stringify({ repo: summary.repo, rows: summary.rows, failed_rows: summary.failed_rows, rows_without_evidence: summary.rows_without_evidence })}\n`);
        if (summary.failed_rows) failures++;
        continue;
      }
      const records = readRecords(repoDir);
      if (step === 'ci') {
        const numbers = ciNumbersFor(records, ciCaptureFrom);
        const batches = readCiBatches(repoDir, numbers);
        const result: ReturnType<typeof captureRepoCi> = skipCi ? { fetched: 0, deferred: skipCi } : captureRepoCi(entry.repo, repoDir, batches, input.graphql, log);
        // These two are about one repo; the others would stop the next repo as well.
        if (result.deferred && result.deferred !== 'incomplete_response' && result.deferred !== 'no_permission') skipCi = result.deferred;
        const coverage = ciCoverage(batches, ciCaptureFrom, result.deferred);
        if (coverage.status === 'deferred') log(`warn: ${entry.repo}: deferred CI for ${coverage.pending_prs} PRs (${coverage.reason})`);
        writeCiReceipt(repoDir, coverage, ciCensusHash(batches));
        ciReports.push({ repo: entry.repo, ci_capture: coverage });
        io.writeStdout(`${JSON.stringify({ repo: entry.repo, step, prs: numbers.length, batches: batches.length, fetched: result.fetched, failed: 0, ci_capture: coverage })}\n`);
        continue;
      }
      const numbers = records.map((record) => record.pr_number);
      const result = captureRepo(step, entry.repo, repoDir, numbers, input.graphql, log);
      io.writeStdout(`${JSON.stringify({ repo: entry.repo, step, prs: numbers.length, ...result })}\n`);
      if (result.failed) failures++;
    } catch (error) {
      failures++;
      if (step === 'ci') ciReports.push({ repo: entry.repo, error: 'capture_failed' });
      io.writeStdout(`${JSON.stringify({ repo: entry.repo, step, error: (error as Error).message.slice(0, 200) })}\n`);
      log(`error: ${entry.repo}: ${(error as Error).message.slice(0, 200)}`);
    }
  }
  if (step === 'ci' && input.out) {
    mkdirSync(dirname(input.out), { recursive: true });
    writeFileSync(input.out, `${JSON.stringify({ step, cohort_manifest_sha256: input.cohortSha256, failures, repos: ciReports }, null, 2)}\n`);
  }
  return { exitCode: failures ? 3 : 0 };
}
