import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runExampleCli } from './cli.js';

const FIXTURES = resolve(__dirname, '../../../../fixtures/arbiter/example-reports');
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function batch(extra: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'example-cli-'));
  dirs.push(root);
  mkdirSync(join(root, 'pipeline', 'scripts', 'arbiter'), { recursive: true });
  writeFileSync(join(root, 'pipeline', 'scripts', 'arbiter', 'rework_risk.py'), '');
  writeFileSync(join(root, 'model.joblib'), '');
  const err: string[] = [];
  const out = join(root, 'out');
  const { exitCode } = runExampleCli('example-batch', [
    '--manifest', join(FIXTURES, 'manifest.json'), '--probe', join(FIXTURES, 'probe.json'), '--batch', 'first-5', '--out', out,
    '--model', join(root, 'model.joblib'), '--pipeline-dir', join(root, 'pipeline'), '--cap-usd', '40', ...extra,
  ], { writeStdout: () => undefined, writeStderr: (text) => err.push(text), cwd: root, env: {} });
  return { exitCode, stderr: err.join(''), started: existsSync(out) };
}

describe('example-batch options', () => {
  it('refuses a per-repo cap that is not owner/name=dollars, before running anything', () => {
    for (const spec of ['openai/codex', 'codex=50', 'openai/codex=fifty', 'openai/codex=-5']) {
      const r = batch([`--cap-usd-for=${spec}`]);
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain('--cap-usd-for takes owner/name=dollars');
      expect(r.started).toBe(false);
    }
  });

  it('refuses a window end that is not a whole number of days inside the lookback', () => {
    for (const days of ['-1', '1.5', '365', 'x']) {
      const r = batch([`--min-age-days=${days}`]);
      expect(r.exitCode).toBe(2);
      expect(r.stderr).toContain('--min-age-days must be a whole number of days');
      expect(r.started).toBe(false);
    }
  });
});
