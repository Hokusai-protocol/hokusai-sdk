import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { reportDraftFixtures } from '../../../core/src/fixtures/arbiter-report.js';
import { DEFAULT_REPORT_POLICY, applyReportSuppression } from '../report/suppression.js';
import { runExampleBatch, type BatchDeps, type BatchOptions, type ScanFiles, type ScoreOutcome, type ScoredInputs } from './batch.js';
import { TrainingExclusion, type ExampleManifest } from './select.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const manifest = {
  manifest_version: '0.1.0',
  issue: 'HOK-3515',
  exclude_corpus_manifests: ['x'],
  window_days: 365,
  horizon_days: 30,
  thresholds: { min_merged_prs_per_year: 0, min_base_is_default_share: 0, min_pr_mapped_commit_share: 0, min_revert_prs_per_year: 20, min_agent_share: 0, supported_conventions: ['squash'] },
  candidates: [
    { repo: 'acme/one', batch: 'b1', role: 'primary' },
    { repo: 'acme/two', batch: 'b1', role: 'primary' },
    { repo: 'acme/spare', batch: 'b1', role: 'swap' },
    { repo: 'other/batch', batch: 'b2', role: 'primary' },
  ],
} as ExampleManifest;

/** A descriptive scan with no retrospective: what the batch produces before scoring exists. */
function payload(repo: string): string {
  const d = reportDraftFixtures.full();
  d.data_origin = 'scan';
  const [owner, name] = repo.split('/');
  d.repo = { host: 'github', owner: owner!, name: name! };
  d.scan.scanner.version = '9.9.9';
  return JSON.stringify(applyReportSuppression(d, DEFAULT_REPORT_POLICY));
}

function harness(over: Partial<BatchDeps> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  let clock = 1_000_000;
  const deps: BatchDeps = {
    runScan: (repo, _asOf, out) => {
      calls.push(repo);
      writeFileSync(out, payload(repo));
      clock += 1_000;
      return { exitCode: 0, stderrTail: '' };
    },
    rateLimit: () => ({ remaining: 5_000, resetAt: 0 }),
    sleep: () => undefined,
    now: () => clock,
    log: (l) => logs.push(l),
    ...over,
  };
  const outDir = mkdtempSync(join(tmpdir(), 'example-batch-'));
  dirs.push(outDir);
  const opts: BatchOptions = {
    manifest,
    probe: { as_of: '2026-11-19T00:00:00.000Z', results: [{ repo: 'acme/one', eligible: true }, { repo: 'acme/two', eligible: false }, { repo: 'acme/spare', eligible: true }] },
    batch: 'b1',
    outDir,
    asOf: '2026-11-19T00:00:00.000Z',
    exclusion: new TrainingExclusion(),
    versions: { scanner: '9.9.9' },
    runInfo: { model: null },
  };
  return { calls, logs, deps, opts, outDir };
}

describe('runExampleBatch', () => {
  it('scans and re-scans eligible primaries only, and review blocks an unscored report', () => {
    const h = harness();
    const state = runExampleBatch(h.opts, h.deps);
    expect(h.calls).toEqual(['acme/one', 'acme/one']);
    const one = state.repos['acme/one']!;
    expect(one.steps.scan).toMatchObject({ status: 'done', wall_ms: 1000 });
    expect(one.steps.score?.status).toBe('unavailable');
    expect(one.review?.passed).toBe(false);
    expect(one.review?.failed).toContain('retrospective_present');
    expect(one.review?.failed).not.toContain('rescan_reproduces');
    expect(h.logs).toContain('skip acme/two: not eligible in the probe');
    expect(JSON.parse(readFileSync(join(h.outDir, 'run.json'), 'utf8'))).toMatchObject({ batch: 'b1', model: null });
  });

  it('resumes without re-running finished scans', () => {
    const h = harness();
    runExampleBatch(h.opts, h.deps);
    runExampleBatch(h.opts, h.deps);
    expect(h.calls).toEqual(['acme/one', 'acme/one']);
    runExampleBatch({ ...h.opts, force: true }, h.deps);
    expect(h.calls).toHaveLength(4);
  });

  it('matches --repo case-insensitively, as GitHub resolves names', () => {
    const h = harness();
    runExampleBatch({ ...h.opts, only: 'Acme/One' }, h.deps);
    expect(new Set(h.calls)).toEqual(new Set(['acme/one']));
  });

  it('runs swaps only when asked', () => {
    const h = harness();
    runExampleBatch({ ...h.opts, roles: ['primary', 'swap'] }, h.deps);
    expect(h.calls).toEqual(['acme/one', 'acme/one', 'acme/spare', 'acme/spare']);
  });

  it('skips the re-scan when asked, and review then fails rescan_reproduces', () => {
    const h = harness();
    const state = runExampleBatch({ ...h.opts, rescan: false }, h.deps);
    expect(h.calls).toEqual(['acme/one']);
    expect(state.repos['acme/one']!.review?.failed).toContain('rescan_reproduces');
  });

  it('records a failed scan and skips its re-scan', () => {
    const h = harness({ runScan: (repo) => (h.calls.push(repo), { exitCode: 3, stderrTail: 'error: clone failed' }) });
    const state = runExampleBatch(h.opts, h.deps);
    expect(state.repos['acme/one']!.steps.scan).toMatchObject({ status: 'failed', exit_code: 3, detail: 'error: clone failed' });
    expect(state.repos['acme/one']!.steps.rescan).toBeUndefined();
    expect(state.repos['acme/one']!.review).toBeUndefined();
  });

  it('waits for the rate-limit reset when the budget is low', () => {
    const slept: number[] = [];
    const h = harness({ rateLimit: () => ({ remaining: 10, resetAt: 1_060_000 }), sleep: (ms) => slept.push(ms) });
    runExampleBatch(h.opts, h.deps);
    expect(slept[0]).toBe(65_000);
  });

  it('refuses to mix batches or clocks in one output directory', () => {
    const h = harness();
    runExampleBatch(h.opts, h.deps);
    expect(() => runExampleBatch({ ...h.opts, asOf: '2026-12-01T00:00:00.000Z' }, h.deps)).toThrow(/new --out/);
  });

  it('never scans a corpus repo even if the probe says eligible', () => {
    const h = harness();
    runExampleBatch({ ...h.opts, exclusion: new TrainingExclusion().addCorpusManifest({ repos: [{ repo: 'acme/one' }] }) }, h.deps);
    expect(h.calls).toEqual([]);
  });
});

describe('runExampleBatch with scoring', () => {
  const SCORED: ScoredInputs = { scores: '/out/scores.json', scoresSha256: 'a'.repeat(64), lookbackDays: 365, minAgeDays: 30 };
  function scoring(outcomes: ScoreOutcome[]) {
    const scans: (ScoredInputs | undefined)[] = [];
    const files: (ScanFiles | undefined)[] = [];
    const scoreCalls: { repo: string; dir: string; force: boolean }[] = [];
    const h = harness({
      runScore: (repo, _asOf, dir, force) => {
        scoreCalls.push({ repo, dir, force });
        return outcomes.shift() ?? { status: 'done', wallMs: 60_000, costUsd: 29.08, scored: SCORED };
      },
    });
    const base = h.deps.runScan.bind(h.deps);
    h.deps.runScan = (repo, asOf, out, scored, scanFiles) => (scans.push(scored), files.push(scanFiles), base(repo, asOf, out));
    return { ...h, scans, files, scoreCalls };
  }

  it('scores first, pins both scans to the scores, and records cost and wall time per report', () => {
    const h = scoring([]);
    const state = runExampleBatch(h.opts, h.deps);
    const one = state.repos['acme/one']!;
    expect(h.scoreCalls).toEqual([{ repo: 'acme/one', dir: join(h.outDir, 'acme__one', 'scored'), force: false }]);
    expect(h.scans).toEqual([SCORED, SCORED]);
    expect(one.steps.score).toMatchObject({ status: 'done', wall_ms: 60_000, cost_usd: 29.08 });
    expect(one.steps.render?.status).toBe('unavailable');
    // Collection and scoring, two scans of one second each, and the review.
    expect(one.totals).toEqual({ wall_ms: 62_000 + (one.steps.review?.wall_ms ?? 0), cost_usd: 29.08 });
  });

  it('does not scan a repo whose scoring stopped at the cap, and picks it up on the next run', () => {
    const h = scoring([{ status: 'partial', wallMs: 30_000, costUsd: 40, detail: 'score: partial' }]);
    const stopped = runExampleBatch(h.opts, h.deps).repos['acme/one']!;
    expect(stopped.steps.score).toMatchObject({ status: 'partial', cost_usd: 40 });
    expect(stopped.steps.scan).toBeUndefined();
    expect(h.calls).toEqual([]);
    expect(stopped.totals).toEqual({ wall_ms: 30_000, cost_usd: 40 });

    const resumed = runExampleBatch(h.opts, h.deps).repos['acme/one']!;
    expect(resumed.steps.score?.status).toBe('done');
    expect(h.calls).toEqual(['acme/one', 'acme/one']);
  });

  it('records a refused or failed scoring run and moves on', () => {
    const h = scoring([{ status: 'failed', wallMs: 0, costUsd: 0, detail: 'consent_required: acme/one is private' }]);
    const one = runExampleBatch(h.opts, h.deps).repos['acme/one']!;
    expect(one.steps.score).toMatchObject({ status: 'failed', detail: 'consent_required: acme/one is private' });
    expect(h.calls).toEqual([]);
    expect(one.review).toBeUndefined();
  });

  it('gives the scan and the re-scan each its own checkpoint and log, so either resumes and neither reuses the other', () => {
    const h = scoring([]);
    runExampleBatch(h.opts, h.deps);
    const dir = join(h.outDir, 'acme__one');
    expect(h.files).toEqual([
      { stateDir: join(dir, 'scan-state'), logPath: join(dir, 'logs', 'scan.log') },
      { stateDir: join(dir, 'rescan-state'), logPath: join(dir, 'logs', 'rescan.log') },
    ]);
  });

  it('re-scans when new scores arrive, even at the same cost, and not when they are unchanged', () => {
    const h = scoring([]);
    runExampleBatch(h.opts, h.deps);
    runExampleBatch(h.opts, h.deps);
    expect(h.calls).toHaveLength(2);
    // A narrower window can rewrite the scores file without changing what the readings cost.
    h.deps.runScore = () => ({ status: 'done', wallMs: 90_000, costUsd: 29.08, scored: { ...SCORED, scoresSha256: 'b'.repeat(64) } });
    runExampleBatch(h.opts, h.deps);
    expect(h.calls).toHaveLength(4);
    expect(h.scans.at(-1)!.scoresSha256).toBe('b'.repeat(64));
  });

  it('never scores a corpus repo', () => {
    const h = scoring([]);
    runExampleBatch({ ...h.opts, exclusion: new TrainingExclusion().addCorpusManifest({ repos: [{ repo: 'acme/one' }] }) }, h.deps);
    expect(h.scoreCalls).toEqual([]);
  });
});
