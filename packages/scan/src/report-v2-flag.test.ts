/**
 * `report --report-v2` is off by default (HOK-2826 step 6a). With it off, the
 * report command must emit exactly what it emitted before the flag existed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  validateArbiterReportV1,
  validateArbiterReportV2,
  type ArbiterReportV1,
  type ArbiterReportV2,
} from '@hokusai/core';
import { runScanCliAsync } from './cli-core.js';
import { fixtureBundle } from './retrospective/scorer-fixtures.js';

const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../fixtures/arbiter/scan',
);

/**
 * SHA-256 of `report --offline --no-state --lookback-days 730 --as-of
 * <inputs.as_of>` on each existing scan fixture, captured with the build at
 * commit 91cce83, before this flag was added. The scanner's own version is
 * replaced with `X` first, so a release bump does not change the hash.
 *
 * Never re-capture to make this pass. A mismatch means the default output
 * changed.
 */
const V1_OUTPUT_BEFORE_FLAG: Record<string, string> = {
  'case-01-simple-merge':
    '5dda5712430206ab13edf211a6078608b3534821f2a6b8ee0c444705c43bd024',
  'case-02-followup-deletion':
    '9bdc423d2376e6288b670f6d0d4466fdd2aeabf49daef00686f230645c68e595',
  'case-03-empty-diff':
    '0a2c24879dab7740c7a550e91c6aaf64d2366fed8e65a6c67ee487b1ade4ce2a',
};
const withoutScannerVersion = (output: string): string =>
  output.replace(/("package": "@hokusai\/scan",\s+"version": ")[^"]+/, '$1X');
const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
const temp = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

interface Inputs {
  github_repo: string;
  integration_branch: string;
  checkout_ref: string;
  as_of: string;
}
function restore(name: string): { repoDir: string; inputs: Inputs } {
  const inputs = JSON.parse(
    readFileSync(join(FIXTURES, name, 'inputs.json'), 'utf8'),
  ) as Inputs;
  const repoDir = temp(`scan-v2-flag-${name}-`);
  const git = (args: string[]) =>
    execFileSync('git', args, { cwd: repoDir, stdio: 'pipe' });
  git(['init', '-q', '-b', '_restore']);
  git([
    'fetch',
    '-q',
    join(FIXTURES, name, 'repo.bundle'),
    'refs/heads/*:refs/heads/*',
  ]);
  git(['checkout', '-q', inputs.checkout_ref]);
  return { repoDir, inputs };
}
async function report(
  name: string,
  extra: string[] = [],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const { repoDir, inputs } = restore(name);
  const stdout: string[] = [];
  const stderr: string[] = [];
  const result = await runScanCliAsync(
    [
      'report',
      '--repo',
      repoDir,
      '--github-repo',
      inputs.github_repo,
      '--integration-branch',
      inputs.integration_branch,
      '--as-of',
      inputs.as_of,
      '--lookback-days',
      '730',
      '--offline',
      '--no-state',
      ...extra,
    ],
    {
      writeStdout: (text) => stdout.push(text),
      writeStderr: (text) => stderr.push(text),
      env: {},
    },
  );
  return {
    exitCode: result.exitCode,
    stdout: stdout.join(''),
    stderr: stderr.join(''),
  };
}

describe('report without --report-v2', () => {
  it.each(Object.keys(V1_OUTPUT_BEFORE_FLAG))(
    '%s: output is byte-identical to the output before the flag existed',
    async (name) => {
      const { exitCode, stdout } = await report(name);
      expect(exitCode).toBe(0);
      const parsed = JSON.parse(stdout) as ArbiterReportV1;
      expect(parsed.schema_version).toBe('arbiter_report/v1');
      expect(parsed.prs.length).toBeGreaterThan(0);
      expect(validateArbiterReportV1(parsed).ok).toBe(true);
      expect(sha256(withoutScannerVersion(stdout))).toBe(
        V1_OUTPUT_BEFORE_FLAG[name],
      );
    },
    60_000,
  );
});

describe('report --report-v2', () => {
  it('emits a valid v2 report whose descriptive part is the v1 report', async () => {
    const name = 'case-02-followup-deletion';
    const v1 = JSON.parse((await report(name)).stdout) as ArbiterReportV1;
    const { exitCode, stdout } = await report(name, ['--report-v2']);
    expect(exitCode).toBe(0);
    const v2 = JSON.parse(stdout) as ArbiterReportV2;
    const validated = validateArbiterReportV2(v2);
    expect(validated.ok ? [] : validated.errors).toEqual([]);
    expect(v2.schema_version).toBe('arbiter_report/v2');
    // No artifact was pinned, so there is no predictive claim.
    expect(v2.retrospective).toEqual({
      status: 'unavailable',
      unavailable_reasons: ['no_artifact'],
      heads: [],
      calibrations: [],
      results: [],
      scored_not_reported: null,
    });
    expect(v2.eligibility.retrospective).toBe(false);
    expect(v2.data_origin).toBe('scan');
    for (const key of [
      'repo',
      'scan',
      'coverage',
      'aggregates',
      'cost',
    ] as const)
      expect(v2[key]).toEqual(v1[key]);
    expect(v2.prs.map((pr) => pr.labels)).toEqual(
      v1.prs.map((pr) => pr.labels),
    );
    for (const pr of v2.prs) {
      expect(pr.predictions).toEqual([]);
      expect(pr.agent_at_merge).toBe('unknown');
    }
  }, 60_000);

  const pinArgs = (): string[] => {
    const dir = temp('scan-v2-flag-pin-');
    const bundle = fixtureBundle();
    writeFileSync(join(dir, 'artifact.json'), bundle.artifact);
    writeFileSync(join(dir, 'split.json'), bundle.splitManifest);
    return [
      '--retrospective-artifact',
      join(dir, 'artifact.json'),
      '--retrospective-split-manifest',
      join(dir, 'split.json'),
      '--retrospective-artifact-sha256',
      bundle.expected.artifact_sha256,
      '--retrospective-target',
      bundle.expected.target,
      '--retrospective-horizon',
      String(bundle.expected.horizon_days),
    ];
  };
  const fails = async (extra: string[], message: RegExp) => {
    const result = await report('case-01-simple-merge', extra);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toMatch(message);
  };

  it(
    'rejects an artifact pin without --report-v2',
    () => fails(pinArgs(), /require --report-v2/),
    60_000,
  );

  it(
    'rejects a partial pin',
    () => fails(['--report-v2', ...pinArgs().slice(0, 4)], /needs all of/),
    60_000,
  );

  it('rejects a malformed digest or horizon', async () => {
    const args = pinArgs();
    await fails(
      ['--report-v2', ...args.map((a, i) => (i === 5 ? 'ABC' : a))],
      /64 lowercase hex/,
    );
    await fails(
      ['--report-v2', ...args.map((a, i) => (i === 9 ? '45' : a))],
      /14, 30 or 60/,
    );
    await fails(
      ['--report-v2', ...args.map((a, i) => (i === 1 ? '/nonexistent' : a))],
      /readable file/,
    );
  }, 60_000);

  it(
    'rejects --contribute, which sends v1',
    () =>
      fails(['--report-v2', '--contribute', '--dry-run'], /cannot be combined/),
    60_000,
  );

  it(
    'fails, with no report, when the pinned artifact cannot be verified for this repo',
    () =>
      // Offline there is no repository ID, so membership cannot be checked.
      fails(['--report-v2', ...pinArgs()], /repo_identity_missing/),
    60_000,
  );
});
