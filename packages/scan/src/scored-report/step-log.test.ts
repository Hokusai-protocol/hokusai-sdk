import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultScoredReportDeps } from './cli.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('step log', () => {
  it('appends the whole stderr of every run, while the state keeps only the tail', () => {
    const pipelineDir = mkdtempSync(join(tmpdir(), 'step-log-'));
    dirs.push(pipelineDir);
    mkdirSync(join(pipelineDir, 'scripts', 'arbiter'), { recursive: true });
    // A stand-in scorer, run by `sh` in place of Python: ten warning lines, then exit 1.
    writeFileSync(join(pipelineDir, 'scripts', 'arbiter', 'rework_risk.py'), 'for i in 1 2 3 4 5 6 7 8 9 10; do echo "warn: line $i" >&2; done\nexit 1\n');
    const deps = defaultScoredReportDeps({ env: { ...process.env, GITHUB_TOKEN: 'x' }, pipelineDir, python: '/bin/sh', log: () => undefined });
    const log = join(pipelineDir, 'out', 'logs', 'score.log');
    const first = deps.runScorer([], log);
    deps.runScorer([], log);
    expect(first.exitCode).toBe(1);
    expect(first.stderrTail).not.toContain('warn: line 1\n');
    const text = readFileSync(log, 'utf8');
    expect(text.match(/warn: line 1\n/g)).toHaveLength(2);
    expect(text.match(/^--- .* exit 1$/gm)).toHaveLength(2);
  });
});
