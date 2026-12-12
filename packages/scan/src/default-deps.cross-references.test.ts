import { describe, expect, it } from 'vitest';
import { createDefaultDeps } from './default-deps.js';

const target = { owner: 'org', repo: 'repo', repoDir: '/nonexistent', integrationBranch: 'main' };
const event = (kind: string, n: number) => ({ event: kind, created_at: '2026-01-02T00:00:00Z', source: { issue: { html_url: `https://github.com/org/repo/pull/${n}`, user: { login: 'dev', type: 'User' } } } });
const pageOf = (args: readonly string[]) => Number(/[?&]page=(\d+)/.exec(args[1] ?? '')?.[1] ?? 1);

describe('per-PR cross-references', () => {
  it('reads past the first page of a busy timeline', () => {
    const pages: number[] = [];
    const deps = createDefaultDeps(target, { runGh: (args) => {
      pages.push(pageOf(args));
      const events = pageOf(args) === 1 ? Array.from({ length: 100 }, (_, i) => event(i === 0 ? 'cross-referenced' : 'commented', i))
        : [event('cross-referenced', 500), event('labeled', 501)];
      return { stdout: JSON.stringify(events), stderr: '', exitCode: 0, failed: false };
    } });
    expect(deps.github.listCrossReferences(7).map((ref) => ref.url)).toEqual(['https://github.com/org/repo/pull/0', 'https://github.com/org/repo/pull/500']);
    expect(pages).toEqual([1, 2]);
  });

  it('stops at the first 100 cross-references, as the batched lookup does', () => {
    const pages: number[] = [];
    const deps = createDefaultDeps(target, { runGh: (args) => {
      pages.push(pageOf(args));
      return { stdout: JSON.stringify(Array.from({ length: 100 }, (_, i) => event(i < 60 ? 'cross-referenced' : 'commented', pageOf(args) * 1000 + i))), stderr: '', exitCode: 0, failed: false };
    } });
    expect(deps.github.listCrossReferences(7)).toHaveLength(100);
    expect(pages).toEqual([1, 2]);
  });

  it('returns nothing, never a partial list, when a later page fails', () => {
    const deps = createDefaultDeps(target, { runGh: (args) => pageOf(args) === 1
      ? { stdout: JSON.stringify(Array.from({ length: 100 }, (_, i) => event(i < 3 ? 'cross-referenced' : 'commented', i))), stderr: '', exitCode: 0, failed: false }
      : { stdout: '', stderr: 'HTTP 502', exitCode: 1, failed: true } });
    expect(deps.github.listCrossReferences(7)).toEqual([]);
  });
});
