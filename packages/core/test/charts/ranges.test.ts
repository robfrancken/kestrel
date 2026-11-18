import { describe, expect, it } from 'vitest';

import { XRanges } from '#core/charts/ranges';

// The x ranges chart.data thins with in one pass (WP 5.15 plan §2.3): equal ranges over a span that grows, by
// merging neighbouring ranges, to take every x it is given, so it never needs the x range up front.

/** Ranges whose slots hold the x values they were given. */
const ranges = (count: number, lo: number, hi: number) =>
  new XRanges<number[]>(count, lo, hi, (into, from) => void into.push(...from));
const put = (r: XRanges<number[]>, ...xs: number[]): void => {
  for (const x of xs) r.slot(x, () => []).push(x);
};
const slots = (r: XRanges<number[]>) => r.entries().map(({ mid, value }) => [mid, value]);

describe('XRanges', () => {
  it('spreads its first span over the ranges, the highest x in the last one', () => {
    const r = ranges(4, 0, 3);
    put(r, 0, 1.5, 3);
    expect(slots(r)).toEqual([
      [0.5, [0]],
      [1.5, [1.5]],
      [3.5, [3]],
    ]);
  });

  it('grows up by merging neighbouring ranges, keeping its low end', () => {
    const r = ranges(4, 0, 3);
    put(r, 0, 1, 2, 3, 5);
    expect(slots(r)).toEqual([
      [1, [0, 1]],
      [3, [2, 3]],
      [5, [5]],
    ]);
  });

  it('grows down by merging neighbouring ranges, keeping its high end', () => {
    const r = ranges(4, 0, 3);
    put(r, 0, 1, 2, 3, -3);
    expect(slots(r)).toEqual([
      [-3, [-3]],
      [1, [0, 1]],
      [3, [2, 3]],
    ]);
  });

  it('takes a far value in one step, whatever the distance, and never holds more than its count', () => {
    const r = ranges(8, 5, 5);
    put(r, 5, 5, 1e15, -1e15);
    const found = r.entries();
    expect(found.length).toBeLessThanOrEqual(8);
    expect(found.flatMap((e) => e.value).sort((a, b) => a - b)).toEqual([-1e15, 5, 5, 1e15]);
    expect(found.map((e) => e.mid)).toEqual([...found.map((e) => e.mid)].sort((a, b) => a - b));
  });

  it('keeps every value in a range whose span holds it', () => {
    const r = ranges(16, 0, 100);
    const xs = Array.from({ length: 1_000 }, (_, i) => (i * 7_919) % 5_000 - 2_500);
    put(r, ...xs);
    for (const { mid, value } of r.entries())
      for (const x of value) expect(Math.abs(x - mid)).toBeLessThanOrEqual(r.rangeWidth / 2 + 1e-9);
    expect(r.entries().flatMap((e) => e.value)).toHaveLength(1_000);
  });

  it('needs an even count of at least 2', () => {
    expect(() => ranges(3, 0, 1)).toThrow();
    expect(() => ranges(0, 0, 1)).toThrow();
  });
});
