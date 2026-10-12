import { describe, expect, it } from 'vitest';

import { median, percentile } from '../stats.ts';

describe('median', () => {
  it('takes the middle of 5 samples, in any order', () => {
    expect(median([5, 1, 4, 2, 3])).toBe(3);
  });

  it('averages the two middle samples of an even count', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it('rejects an empty list', () => {
    expect(() => median([])).toThrow(/no samples/i);
  });
});

describe('percentile (nearest rank)', () => {
  it('p95 of 5 samples is the largest', () => {
    expect(percentile([10, 50, 20, 40, 30], 95)).toBe(50);
  });

  it('p50 of 5 samples is the third smallest', () => {
    expect(percentile([10, 50, 20, 40, 30], 50)).toBe(30);
  });

  it('p95 of 20 samples is the 19th smallest', () => {
    const values = Array.from({ length: 20 }, (_, i) => 20 - i);
    expect(percentile(values, 95)).toBe(19);
  });

  it('p0 is the smallest', () => {
    expect(percentile([3, 1, 2], 0)).toBe(1);
  });

  it('does not reorder the caller’s array', () => {
    const values = [3, 1, 2];
    percentile(values, 95);
    expect(values).toEqual([3, 1, 2]);
  });
});
