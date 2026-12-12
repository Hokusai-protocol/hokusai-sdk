import { describe, expect, it } from 'vitest';
import { stepTimeoutMs } from './cli.js';

const SIX_HOURS = 6 * 60 * 60 * 1000;

describe('step time limit', () => {
  it('gives the report scan time in proportion to its window, never less than the fixed limit', () => {
    expect(stepTimeoutMs(['report', 'o/r', '--max-prs', '2000'])).toBe(2000 * 30_000);
    expect(stepTimeoutMs(['report', 'o/r', '--max-prs', '100'])).toBe(SIX_HOURS);
    expect(stepTimeoutMs(['report', 'o/r'])).toBe(SIX_HOURS);
    expect(stepTimeoutMs(['report', 'o/r', '--max-prs'])).toBe(SIX_HOURS);
  });
  it('keeps the fixed limit for every other step', () => {
    expect(stepTimeoutMs(['corpus-enumerate', '--max-prs', '2000'])).toBe(SIX_HOURS);
  });
});
