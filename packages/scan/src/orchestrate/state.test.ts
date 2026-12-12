import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { openScanProgress, readScanState, scanConfigHash, writeScanState, type ScanStateRow, type ScanStateVersions } from './state.js';
import { reportDraftFixtures } from '../../../core/src/fixtures/arbiter-report.js';
const tempDirs: string[] = [];
const dir = () => { const value = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-state-')); tempDirs.push(value); return value; };
const versions: ScanStateVersions = { scannerVersion: '1.0.0', labellerVersion: '1.0.0', normalizationVersion: '1.0.0', integrationBranch: 'develop', config: { horizons: [14, 30] } };
afterEach(() => { for (const value of tempDirs.splice(0)) fs.rmSync(value, { recursive: true, force: true }); });
describe('local report state', () => {
  it('hashes config deterministically and invalidates version/config/ref changes', () => {
    expect(scanConfigHash({ b: 2, a: 1 })).toBe(scanConfigHash({ a: 1, b: 2 }));
    const root = dir(); writeScanState(root, versions, null, []);
    expect(readScanState(root, versions, () => true).invalidated).toBe(false);
    expect(readScanState(root, { ...versions, scannerVersion: '2.0.0' }, () => true).invalidated).toBe(true);
    const source = reportDraftFixtures.full().prs[0]!;
    const row: ScanStateRow = { merge_sha: 'a'.repeat(40), merged_at_epoch: 1_780_272_000, pr_number: source.pr_number, merged_at: source.merged_at, attribution: source.attribution, features: source.features, labels_by_horizon: Object.fromEntries(source.labels.map((label) => [String(label.horizon_days), label])) };
    writeScanState(root, versions, row.merge_sha, [row]);
    expect(readScanState(root, versions, () => false).invalidated).toBe(true);
  });
  it('recovers from corrupt state and does not write raw metadata fields', () => {
    const root = dir(); writeScanState(root, versions, null, []);
    fs.writeFileSync(path.join(root, 'state.json'), '{');
    expect(readScanState(root, versions, () => true)).toMatchObject({ invalidated: true, rows: [] });
    writeScanState(root, versions, null, []);
    const bytes = fs.readFileSync(path.join(root, 'prs.jsonl'), 'utf8');
    expect(bytes).not.toMatch(/title|body|author|branch|sha/i);
  });
  it('rejects caller-controlled raw metadata in cache rows', () => {
    const root = dir();
    const source = reportDraftFixtures.full().prs[0]!;
    const row = { merge_sha: 'a'.repeat(40), merged_at_epoch: 1_780_272_000, pr_number: source.pr_number, merged_at: source.merged_at, attribution: source.attribution, features: source.features, labels_by_horizon: Object.fromEntries(source.labels.map((label) => [String(label.horizon_days), label])), title: 'raw PR title' };
    expect(() => writeScanState(root, versions, null, [row as ScanStateRow])).toThrow('Invalid derived scan cache row');
  });
});

describe('progress of an unfinished scan', () => {
  const sha = (n: number) => n.toString(16).padStart(40, '0');
  const rowOf = (n: number): ScanStateRow => { const pr = reportDraftFixtures.full().prs[0]!; return { merge_sha: sha(n), merged_at_epoch: n, pr_number: n, merged_at: pr.merged_at, attribution: pr.attribution, features: pr.features, labels_by_horizon: {} }; };

  it('returns the rows an interrupted scan finished, and is never read as a finished checkpoint', () => {
    const root = dir();
    const first = openScanProgress(root, versions, null);
    expect(first.rows).toEqual([]);
    first.append(rowOf(1)); first.append(rowOf(2));
    expect(readScanState(root, versions, () => true)).toEqual({ header: null, rows: [], invalidated: false });
    const resumed = openScanProgress(root, versions, null);
    expect(resumed.rows.map((row) => row.pr_number)).toEqual([1, 2]);
    resumed.append(rowOf(3));
    expect(openScanProgress(root, versions, null).rows).toHaveLength(3);
  });

  it('drops a line cut short by a kill and keeps the complete ones', () => {
    const root = dir();
    const progress = openScanProgress(root, versions, null);
    progress.append(rowOf(1));
    fs.appendFileSync(path.join(root, 'progress.jsonl'), JSON.stringify(rowOf(2)).slice(0, 40));
    const resumed = openScanProgress(root, versions, null);
    expect(resumed.rows.map((row) => row.pr_number)).toEqual([1]);
    resumed.append(rowOf(3));
    expect(openScanProgress(root, versions, null).rows.map((row) => row.pr_number)).toEqual([1, 3]);
  });

  it('starts again when the versions, config or starting cursor changed, or a row is not valid', () => {
    const root = dir();
    openScanProgress(root, versions, null).append(rowOf(1));
    expect(openScanProgress(root, { ...versions, scannerVersion: '2.0.0' }, null).rows).toEqual([]);
    openScanProgress(root, versions, null).append(rowOf(1));
    expect(openScanProgress(root, versions, sha(9)).rows).toEqual([]);
    openScanProgress(root, versions, null).append(rowOf(1));
    fs.appendFileSync(path.join(root, 'progress.jsonl'), `${JSON.stringify({ ...rowOf(2), title: 'private' })}\n`);
    expect(openScanProgress(root, versions, null).rows).toEqual([]);
    expect(fs.existsSync(path.join(root, 'progress.jsonl'))).toBe(false);
  });

  it('is removed once the scan has finished', () => {
    const root = dir();
    const progress = openScanProgress(root, versions, null);
    progress.append(rowOf(1));
    progress.clear();
    expect(fs.readdirSync(root)).toEqual([]);
    expect(() => progress.append({ ...rowOf(2), title: 'private' } as ScanStateRow)).toThrow('Invalid derived scan cache row');
  });
});
