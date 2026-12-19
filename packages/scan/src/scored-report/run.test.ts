import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { membershipOf } from '../retrospective/precomputed-fixtures.js';
import {
  ScoredReportRefusal,
  checkConsentRecord,
  chooseLookback,
  runScoredReport,
  scoredReportPaths,
  scoredReportWindow,
  scoredReportScanArgs,
  type ScoredReportDeps,
  type ScoredReportOptions,
} from './run.js';

// Every command is simulated: no GitHub call, no model request, no real repository.

const REPO = 'example/repo';
const AS_OF = '2026-12-01T12:00:00.000Z';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'scored-report-'));
  dirs.push(dir);
  return dir;
};

interface World {
  deps: ScoredReportDeps;
  cli: string[][];
  scorer: string[][];
  /** Readings the simulated provider was asked for, across every run. */
  requests: number;
  visibility: 'public' | 'private';
  /** Exit codes the next scorer runs return; default 0. */
  scorerExits: number[];
  failStep: string | null;
  mergedPrs: (days: number) => number;
}
function world(outDir: string): World {
  const paths = scoredReportPaths(outDir, REPO);
  const paid = new Set<number>();
  const touch = (path: string, body = '') => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  };
  const w: World = {
    cli: [],
    scorer: [],
    requests: 0,
    visibility: 'public',
    scorerExits: [],
    failStep: null,
    mergedPrs: () => 400,
    deps: {
      visibility: () => w.visibility,
      countMergedPrs: (_repo, from, until) =>
        w.mergedPrs(
          Math.round((until.getTime() - from.getTime()) / 86_400_000),
        ),
      insideGitWorkTree: () => false,
      trainedOn: () => false,
      now: (() => {
        let t = Date.parse(AS_OF);
        return () => (t += 1000);
      })(),
      log: () => undefined,
      runCli: (args) => {
        w.cli.push([...args]);
        const step =
          args[0] === 'corpus-features'
            ? args[args.indexOf('--step') + 1]!
            : args[0]!;
        if (w.failStep === step)
          return { exitCode: 3, stderrTail: `${step} broke` };
        if (step === 'corpus-enumerate')
          touch(join(paths.repoDir, 'enumeration.json'), '{}');
        if (step === 'corpus-backfill')
          mkdirSync(join(paths.repoDir, 'repo.git'), { recursive: true });
        if (step === 'evidence')
          mkdirSync(join(paths.repoDir, 'feature-evidence'), {
            recursive: true,
          });
        if (step === 'extract') touch(join(paths.repoDir, 'features.jsonl.gz'));
        if (step === 'report')
          touch(
            args[args.indexOf('--out') + 1]!,
            '{"schema_version":"arbiter_report/v2"}',
          );
        return { exitCode: 0, stderrTail: '' };
      },
      // Three PRs to read at $0.02 each. Like the real scorer, it reserves $0.03 a reading
      // against its cap, buys what that allows, and never pays for a reading twice.
      runScorer: (args) => {
        w.scorer.push([...args]);
        const forced = w.scorerExits.shift();
        if (forced !== undefined && forced !== 0)
          return { exitCode: forced, stderrTail: 'scorer failed' };
        const cap = Number(args[args.indexOf('--cap-usd') + 1]);
        const before = paid.size;
        const affordable = Math.floor((cap + 1e-9) / 0.03);
        for (const pr of [1, 2, 3]
          .filter((n) => !paid.has(n))
          .slice(0, affordable))
          paid.add(pr);
        w.requests += paid.size - before;
        touch(
          args[args.indexOf('--out') + 1]!,
          JSON.stringify({
            header: {
              model_file_sha256: 'c'.repeat(64),
              complete: paid.size === 3,
              unresolved_readings: 3 - paid.size,
              spend: {
                actual_usd: (paid.size - before) * 0.02,
                window_usd: paid.size * 0.02,
                reservation_usd_per_row: 0.03,
              },
            },
            rows: [...paid].map((pr) => ({ pr_number: pr, probability: 0.5 })),
          }),
        );
        return { exitCode: paid.size === 3 ? 0 : 2, stderrTail: '' };
      },
    },
  };
  return w;
}
const options = (
  outDir: string,
  over: Partial<ScoredReportOptions> = {},
): ScoredReportOptions => ({
  repo: REPO,
  outDir,
  asOf: AS_OF,
  capUsd: 40,
  model: '/models/rework-risk.joblib',
  exclusion: membershipOf('corpus/one'),
  exclusionArgs: ['--exclude-corpus-manifest', '/m.json'],
  ...over,
});
const stepsRun = (w: World) =>
  w.cli.map((args) =>
    args[0] === 'corpus-features' ? args[args.indexOf('--step') + 1] : args[0],
  );
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof ScoredReportRefusal
      ? error.code
      : `threw ${String(error)}`;
  }
  return null;
};

describe('report-scored', () => {
  it('runs every step in order and records cost and wall time', () => {
    const out = tmp();
    const w = world(out);
    const { exitCode, state } = runScoredReport(options(out), w.deps);
    expect(exitCode).toBe(0);
    expect(stepsRun(w)).toEqual([
      'corpus-enumerate',
      'corpus-backfill',
      'ci',
      'evidence',
      'timeline',
      'extract',
      'report',
    ]);
    expect(Object.keys(state.steps)).toEqual([
      'plan',
      'enumerate',
      'backfill',
      'ci',
      'evidence',
      'timeline',
      'extract',
      'score',
      'report',
    ]);
    expect(
      Object.values(state.steps).every((step) => step.status === 'done'),
    ).toBe(true);

    // The window is the 365 days before as-of, collected in whole UTC days around it.
    expect(state.plan).toEqual({
      visibility: 'public',
      lookback_days: 365,
      min_age_days: 0,
      merged_prs_in_window: 400,
      collect_from: '2025-12-01T00:00:00Z',
      collect_until: '2026-12-02T00:00:00Z',
    });
    expect(
      JSON.parse(readFileSync(scoredReportPaths(out, REPO).manifest, 'utf8')),
    ).toMatchObject({
      window: { merged_from: '2025-12-01', merged_until: '2026-12-02' },
      repos: [{ repo: REPO, status: 'kept' }],
      alternates: [],
    });
    // CI is captured from the window's start, not from the corpus's fixed date.
    for (const args of w.cli.filter((a) => a[0] === 'corpus-features'))
      expect(args.slice(-2)).toEqual([
        '--ci-capture-from',
        '2025-12-01T00:00:00Z',
      ]);

    const scorer = w.scorer[0]!;
    const arg = (name: string, args = scorer) => args[args.indexOf(name) + 1];
    expect(arg('--visibility')).toBe('public');
    expect(scorer).not.toContain('--consent');
    // The scorer reads the report's window to the second, not the whole days collected around it,
    // so it pays for no PR the report leaves out. The scan includes its last second.
    expect([arg('--from'), arg('--until'), arg('--cap-usd')]).toEqual([
      '2025-12-01T12:00:00Z',
      '2026-12-01T12:00:01Z',
      '40',
    ]);

    // The report scan is pinned to the exact scores file and covers the same window.
    const report = w.cli.at(-1)!;
    expect(report.slice(0, 2)).toEqual(['report', REPO]);
    expect([
      arg('--lookback-days', report),
      arg('--max-lookback-days', report),
      arg('--max-prs', report),
      arg('--as-of', report),
    ]).toEqual(['365', '730', '2000', AS_OF]);
    // A window longer than the scan's default limit is not cut short.
    expect(
      arg(
        '--max-lookback-days',
        scoredReportScanArgs({
          repo: REPO,
          asOf: AS_OF,
          lookbackDays: 1654,
          maxPrs: 2000,
          scores: 's',
          scoresSha256: 'x',
          exclusionArgs: [],
          out: 'o',
        }),
      ),
    ).toBe('1654');
    expect(arg('--retrospective-scores-sha256', report)).toBe(
      state.scoring!.scores_sha256,
    );
    expect([
      arg('--retrospective-target', report),
      arg('--retrospective-horizon', report),
    ]).toEqual(['cr-0.2.0', '30']);
    expect(report).toContain('--exclude-corpus-manifest');

    expect(state.scoring).toMatchObject({ rows: 3, window_usd: 0.06 });
    expect(state.scoring!.spent_usd).toBeCloseTo(0.06);
    expect(state.totals.cost_usd).toBeCloseTo(0.06);
    expect(state.totals.wall_ms).toBe(
      Object.values(state.steps).reduce((sum, step) => sum + step.wall_ms, 0),
    );
    expect(state.totals.wall_ms).toBeGreaterThan(0);
  });

  it('a re-run does nothing, and a forced re-run makes no new model requests', () => {
    const out = tmp();
    const w = world(out);
    const first = runScoredReport(options(out), w.deps).state;
    const rows = () =>
      (
        JSON.parse(
          readFileSync(scoredReportPaths(out, REPO).scores, 'utf8'),
        ) as { rows: unknown[] }
      ).rows;
    const firstRows = rows();
    const calls = w.cli.length;
    expect(w.requests).toBe(3);

    const again = runScoredReport(options(out), w.deps);
    expect(again.exitCode).toBe(0);
    expect([w.cli.length, w.scorer.length, w.requests]).toEqual([calls, 1, 3]);

    const forced = runScoredReport(options(out, { force: true }), w.deps);
    expect(forced.exitCode).toBe(0);
    expect(w.scorer.length).toBe(2);
    // Every reading was already paid for: nothing new is requested and nothing more is spent.
    expect(w.requests).toBe(3);
    expect(forced.state.scoring!.spent_usd).toBeCloseTo(
      first.scoring!.spent_usd,
    );
    // The scores are the same. (The file's bytes are not: its header says what this run spent.)
    expect(rows()).toEqual(firstRows);
    // The window is kept, so the re-run covers the same PRs.
    expect(forced.state.plan).toEqual(first.plan);
  });

  it('holds the cap over every scoring pass, keeps what it paid for, and resumes', () => {
    const out = tmp();
    const w = world(out);
    // $0.05 buys one reading per pass (reserved at $0.03): two passes, then $0.01 is left.
    const stopped = runScoredReport(options(out, { capUsd: 0.05 }), w.deps);
    expect(stopped.exitCode).toBe(2);
    expect(stopped.state.steps.score!.status).toBe('partial');
    expect(stopped.state.steps.report).toBeUndefined();
    expect(stepsRun(w)).not.toContain('report');
    expect(w.requests).toBe(2);
    expect(stopped.state.scoring!.spent_usd).toBeCloseTo(0.04);
    const caps = () =>
      w.scorer.map((args) => Number(args[args.indexOf('--cap-usd') + 1]));
    expect(caps()[0]).toBeCloseTo(0.05);
    expect(caps()[1]).toBeCloseTo(0.03);
    expect(caps()).toHaveLength(2);

    // The same cap again buys nothing more.
    const again = runScoredReport(options(out, { capUsd: 0.05 }), w.deps);
    expect(again.exitCode).toBe(2);
    expect(w.requests).toBe(2);

    const resumed = runScoredReport(options(out, { capUsd: 0.1 }), w.deps);
    expect(resumed.exitCode).toBe(0);
    // Collection is not repeated; only the unpaid reading is requested, with what is left of the cap.
    expect(
      stepsRun(w).filter((step) => step === 'corpus-enumerate'),
    ).toHaveLength(1);
    expect(w.requests).toBe(3);
    expect(caps().at(-1)).toBeCloseTo(0.06);
    expect(resumed.state.scoring!.spent_usd).toBeCloseTo(0.06);
    expect(resumed.state.totals.cost_usd).toBeCloseTo(0.06);
    expect(resumed.state.steps.report!.status).toBe('done');
  });

  it('ends the window before the clock when asked, and counts the PR limit back from there', () => {
    const out = tmp();
    const w = world(out);
    // 10 merged PRs a day: 2,000 fit in 200 days, counted back from 30 days before the clock.
    w.mergedPrs = (days) => days * 10;
    const { exitCode, state } = runScoredReport(
      options(out, { minAgeDays: 30 }),
      w.deps,
    );
    expect(exitCode).toBe(0);
    expect(state.plan!.lookback_days).toBe(230);
    expect(state.plan!.min_age_days).toBe(30);
    expect(state.plan!.collect_until).toBe('2026-11-02T00:00:00Z');
    const scorer = w.scorer[0]!;
    expect([
      scorer[scorer.indexOf('--from') + 1],
      scorer[scorer.indexOf('--until') + 1],
    ]).toEqual(['2026-04-15T12:00:00Z', '2026-11-01T12:00:01Z']);
    const report = w.cli.at(-1)!;
    expect([
      report[report.indexOf('--lookback-days') + 1],
      report[report.indexOf('--min-age-days') + 1],
    ]).toEqual(['230', '30']);
    // The same directory with another window end is another run.
    expect(() => runScoredReport(options(out), w.deps)).toThrow(
      /use a new --out/,
    );
  });

  it('resumes a directory written before the window could end early', () => {
    const out = tmp();
    const w = world(out);
    runScoredReport(options(out), w.deps);
    const paths = scoredReportPaths(out, REPO);
    const saved = JSON.parse(readFileSync(paths.state, 'utf8'));
    delete saved.requested.min_age_days;
    delete saved.plan.min_age_days;
    writeFileSync(paths.state, JSON.stringify(saved));
    expect(runScoredReport(options(out), w.deps).exitCode).toBe(0);
    expect(w.cli.at(-1)).not.toContain('--min-age-days');
  });

  it('settles readings already in the cache before buying any', () => {
    const out = tmp();
    const w = world(out);
    const paths = scoredReportPaths(out, REPO);
    mkdirSync(paths.scoreCache, { recursive: true });
    writeFileSync(join(paths.scoreCache, 'answers.jsonl'), '');
    runScoredReport(options(out), w.deps);
    const first = w.scorer[0]!;
    expect(Number(first[first.indexOf('--cap-usd') + 1])).toBe(0);
  });

  it('resumes after a failed step without repeating the finished ones', () => {
    const out = tmp();
    const w = world(out);
    w.failStep = 'timeline';
    const failed = runScoredReport(options(out), w.deps);
    expect(failed.exitCode).toBe(1);
    expect(failed.state.steps.timeline).toMatchObject({
      status: 'failed',
      exit_code: 3,
      detail: 'timeline broke',
    });
    expect(w.scorer).toHaveLength(0);
    w.failStep = null;
    w.cli.length = 0;
    expect(runScoredReport(options(out), w.deps).exitCode).toBe(0);
    expect(stepsRun(w)).toEqual(['timeline', 'extract', 'report']);
  });

  it('gives each step its own log under <out>/logs, so a skipped PR can be traced', () => {
    const out = tmp();
    const w = world(out);
    const logs: string[] = [];
    const deps = { ...w.deps };
    w.deps.runCli = (args, log) => (logs.push(log!), deps.runCli(args));
    w.deps.runScorer = (args, log) => (logs.push(log!), deps.runScorer(args));
    expect(runScoredReport(options(out), w.deps).exitCode).toBe(0);
    const logDir = scoredReportPaths(out, REPO).logs;
    expect(logs.every((log) => log.startsWith(`${logDir}/`))).toBe(true);
    expect(logs.at(-1)).toBe(join(logDir, 'report.log'));
    expect(logs).toContain(join(logDir, 'score.log'));
    expect(logs).toContain(join(logDir, 'timeline.log'));
  });

  it('shortens the window when it holds more PRs than the cap', () => {
    const out = tmp();
    const w = world(out);
    w.mergedPrs = (days) => days * 20; // 7,300 a year
    const { state } = runScoredReport(options(out), w.deps);
    expect(state.plan).toMatchObject({
      lookback_days: 100,
      merged_prs_in_window: 2000,
    });
    expect(w.cli.at(-1)![w.cli.at(-1)!.indexOf('--lookback-days') + 1]).toBe(
      '100',
    );
  });

  it('with --no-report stops after scoring', () => {
    const out = tmp();
    const w = world(out);
    expect(
      runScoredReport(options(out, { report: false }), w.deps).exitCode,
    ).toBe(0);
    expect(stepsRun(w)).not.toContain('report');
  });
});

describe('report-scored: refusals', () => {
  const consent = (dir: string, record: unknown) => {
    const path = join(dir, 'consent.json');
    writeFileSync(path, JSON.stringify(record));
    return path;
  };
  const RECORD = {
    who: 'owner@example.invalid',
    repo: REPO,
    when: '2026-11-30T10:00:00Z',
    disclosure_version: '1.0.0',
  };

  const FINE_TUNED = '/models/rework-risk-0.3.0.json';

  it('sends nothing for a private repository without a consent record', () => {
    const out = tmp();
    const w = world(out);
    w.visibility = 'private';
    expect(
      refusal(() =>
        runScoredReport(options(out, { model: FINE_TUNED }), w.deps),
      ),
    ).toBe('consent_required');
    // Nothing was collected and the scorer was never started.
    expect([w.cli.length, w.scorer.length]).toEqual([0, 0]);
  });

  it('scores a private repository when its consent record is supplied, and passes the record on', () => {
    const out = tmp();
    const w = world(out);
    w.visibility = 'private';
    const path = consent(out, RECORD);
    expect(
      runScoredReport(
        options(out, { consent: path, model: FINE_TUNED }),
        w.deps,
      ).exitCode,
    ).toBe(0);
    const scorer = w.scorer[0]!;
    expect(scorer[scorer.indexOf('--visibility') + 1]).toBe('private');
    expect(scorer[scorer.indexOf('--consent') + 1]).toBe(path);
    // The record is needed on every run: it can be withdrawn between them.
    expect(
      refusal(() =>
        runScoredReport(
          options(out, { force: true, model: FINE_TUNED }),
          w.deps,
        ),
      ),
    ).toBe('consent_required');
  });

  it('never scores a private repository with 0.2.0, even with consent (HOK-3722)', () => {
    const out = tmp();
    const w = world(out);
    w.visibility = 'private';
    expect(
      refusal(() =>
        runScoredReport(
          options(out, { consent: consent(out, RECORD) }),
          w.deps,
        ),
      ),
    ).toBe('private_needs_fine_tuned');
    expect([w.cli.length, w.scorer.length]).toEqual([0, 0]);
  });

  it('refuses a repository the fine-tuned model trained on, before anything is collected', () => {
    const out = tmp();
    const w = world(out);
    const asked: string[] = [];
    w.deps.trainedOn = (repo, model) => {
      asked.push(`${repo} ${model}`);
      return true;
    };
    expect(
      refusal(() =>
        runScoredReport(options(out, { model: FINE_TUNED }), w.deps),
      ),
    ).toBe('in_training_or_holdout');
    expect(asked).toEqual([`${REPO} ${FINE_TUNED}`]);
    // The same reason as a held-out repository: the refusal says nothing about which it is.
    expect(
      refusal(() =>
        runScoredReport(
          options(out, { model: FINE_TUNED, exclusion: membershipOf(REPO) }),
          world(out).deps,
        ),
      ),
    ).toBe('in_training_or_holdout');
    expect([w.cli.length, w.scorer.length]).toEqual([0, 0]);

    w.deps.trainedOn = () => {
      throw new Error('no manifest');
    };
    expect(
      refusal(() =>
        runScoredReport(options(out, { model: FINE_TUNED }), w.deps),
      ),
    ).toBe('membership_unverifiable');
    delete w.deps.trainedOn;
    expect(
      refusal(() =>
        runScoredReport(options(out, { model: FINE_TUNED }), w.deps),
      ),
    ).toBe('membership_unverifiable');
    // 0.2.0 has no such list; its corpus manifests are the check.
    expect(runScoredReport(options(out), w.deps).exitCode).toBe(0);
  });

  it('records the model, its cost per PR and the disclosure, and never mixes in another model', () => {
    const out = tmp();
    const w = world(out);
    w.visibility = 'private';
    const model = join(out, 'rework-risk-0.3.0.json');
    writeFileSync(model, '{"model_version":"rework-risk/0.3.0"}');
    const scorer = w.deps.runScorer.bind(w.deps);
    w.deps.runScorer = (args, log) => {
      const result = scorer(args, log);
      const path = args[args.indexOf('--out') + 1]!;
      const value = JSON.parse(readFileSync(path, 'utf8'));
      value.header.model_file_sha256 = createHash('sha256')
        .update(readFileSync(model))
        .digest('hex');
      value.header.model = {
        model_version: 'rework-risk/0.3.0',
        base_model: 'fixture/base',
      };
      value.header.consent = { disclosure_version: '2026-12-18' };
      value.header.spend.pricing = 'list';
      value.header.spend.usd_per_pr = 0.02;
      writeFileSync(path, JSON.stringify(value));
      return result;
    };
    const { state } = runScoredReport(
      options(out, { model, consent: consent(out, RECORD) }),
      w.deps,
    );
    expect(state.scoring).toMatchObject({
      model_version: 'rework-risk/0.3.0',
      base_model: 'fixture/base',
      usd_per_pr: 0.02,
      pricing: 'list',
      disclosure_version: '2026-12-18',
      spent_usd: 0.06,
    });
    writeFileSync(model, '{"model_version":"rework-risk/0.3.1"}');
    expect(
      refusal(() =>
        runScoredReport(
          options(out, { model, consent: consent(out, RECORD), force: true }),
          w.deps,
        ),
      ),
    ).toBe('state_mismatch');
  });

  it('refuses a consent record for another repository or without a dated signature', () => {
    for (const record of [
      { ...RECORD, repo: 'other/repo' },
      { ...RECORD, when: '2026-11-30' },
      { ...RECORD, who: ' ' },
      'yes',
    ]) {
      const out = tmp();
      const w = world(out);
      w.visibility = 'private';
      expect(
        refusal(() =>
          runScoredReport(
            options(out, { consent: consent(out, record), model: FINE_TUNED }),
            w.deps,
          ),
        ),
      ).toBe('consent_invalid');
      expect(w.scorer).toHaveLength(0);
    }
    expect(() =>
      checkConsentRecord(REPO, JSON.stringify(RECORD)),
    ).not.toThrow();
  });

  it('refuses a training or held-out repository, with one reason for both', () => {
    const out = tmp();
    const w = world(out);
    expect(
      refusal(() =>
        runScoredReport(
          options(out, { exclusion: membershipOf('Example/Repo') }),
          w.deps,
        ),
      ),
    ).toBe('in_training_or_holdout');
    expect(
      refusal(() =>
        runScoredReport(options(out, { exclusion: membershipOf() }), w.deps),
      ),
    ).toBe('membership_unverifiable');
    expect(w.cli).toHaveLength(0);
  });

  it('refuses an output directory inside a git work tree, where PR text could be committed', () => {
    const out = tmp();
    const w = world(out);
    w.deps.insideGitWorkTree = () => true;
    expect(refusal(() => runScoredReport(options(out), w.deps))).toBe(
      'out_inside_git',
    );
  });

  it('refuses to mix another repository, clock or window into an existing run', () => {
    const out = tmp();
    const w = world(out);
    runScoredReport(options(out), w.deps);
    expect(
      refusal(() =>
        runScoredReport(options(out, { asOf: '2026-12-02T00:00:00Z' }), w.deps),
      ),
    ).toBe('state_mismatch');
    expect(
      refusal(() => runScoredReport(options(out, { maxPrs: 500 }), w.deps)),
    ).toBe('state_mismatch');
    expect(
      refusal(() =>
        runScoredReport(options(out, { repo: 'other/repo' }), w.deps),
      ),
    ).toBe('state_mismatch');
  });
});

describe('scoredReportWindow', () => {
  it("is the report scan's window to the second, with the end one second past its last merge", () => {
    expect(
      scoredReportWindow('2026-12-01T23:00:00.000Z', { lookback_days: 281 }),
    ).toEqual({ from: '2026-02-23T23:00:00Z', until: '2026-12-01T23:00:01Z' });
    expect(
      scoredReportWindow('2026-12-01T23:00:00.750Z', {
        lookback_days: 10,
        min_age_days: 3,
      }),
    ).toEqual({ from: '2026-11-21T23:00:00Z', until: '2026-11-28T23:00:01Z' });
  });
});

describe('chooseLookback', () => {
  it('keeps the whole window when it fits, and otherwise the longest one that does', () => {
    expect(chooseLookback(365, 2000, () => 1999)).toEqual({
      days: 365,
      prs: 1999,
    });
    expect(chooseLookback(365, 2000, (days) => days * 10)).toEqual({
      days: 200,
      prs: 2000,
    });
    // Even one day over the cap: the scan's own cap then keeps the newest PRs.
    expect(chooseLookback(365, 2000, (days) => days * 5000)).toEqual({
      days: 1,
      prs: 5000,
    });
  });
});
