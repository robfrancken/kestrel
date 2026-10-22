import { describe, expect, it } from 'vitest';

import { bandScale, linearScale, niceTicks, timeTicks } from '../plot/scale';

// WP 5.15 plan §2.5: the axes' scales and ticks. Times are UTC milliseconds of their wall-clock text, so ticks align
// in UTC.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('niceTicks', () => {
  it('steps by 1, 2 or 5 times a power of ten, covering the range', () => {
    expect(niceTicks(0, 97, 5)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-3.2, 7.9, 5)).toEqual([-4, -2, 0, 2, 4, 6, 8]);
    expect(niceTicks(0.001, 0.0093, 4)).toEqual([0, 0.002, 0.004, 0.006, 0.008, 0.01]);
  });

  it('gives one tick for one value, and finite ticks for huge and tiny ranges', () => {
    expect(niceTicks(42, 42, 5)).toEqual([42]);
    for (const [lo, hi] of [
      [0, 1e300],
      [1e-300, 2e-300],
      [-1e15, 1e15],
    ] as const) {
      const ticks = niceTicks(lo, hi, 5);
      expect(ticks.length).toBeGreaterThan(1);
      expect(ticks.length).toBeLessThan(15);
      expect(ticks.every(Number.isFinite)).toBe(true);
      expect(ticks[0]).toBeLessThanOrEqual(lo);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(hi);
    }
  });
});

describe('timeTicks', () => {
  it('picks the first step that gives at most `count` ticks, aligned in UTC', () => {
    const base = Date.UTC(2026, 2, 5, 9, 7);
    expect(timeTicks(base, base + 2 * HOUR, 10)).toMatchObject({
      unit: 'minute',
      at: [9.25, 9.5, 9.75, 10, 10.25, 10.5, 10.75, 11].map((h) => Date.UTC(2026, 2, 5) + h * HOUR),
    });
  });

  it('ticks years on 1 January, weeks on Mondays and months on the 1st', () => {
    expect(timeTicks(Date.UTC(2023, 5, 1), Date.UTC(2026, 5, 1), 5)).toEqual({
      unit: 'year',
      at: [2024, 2025, 2026].map((y) => Date.UTC(y, 0, 1)),
    });
    const weeks = timeTicks(Date.UTC(2026, 2, 1), Date.UTC(2026, 2, 1) + 40 * DAY, 6);
    expect(weeks.unit).toBe('day');
    expect(weeks.at.map((t) => new Date(t).getUTCDay())).toEqual(weeks.at.map(() => 1));
    const quarters = timeTicks(Date.UTC(2026, 0, 15), Date.UTC(2026, 10, 1), 5);
    expect(quarters).toEqual({ unit: 'month', at: [3, 6, 9].map((m) => Date.UTC(2026, m, 1)) });
  });

  it('gives one tick for one instant', () => {
    expect(timeTicks(Date.UTC(2026, 2, 5), Date.UTC(2026, 2, 5), 5)).toEqual({ unit: 'day', at: [Date.UTC(2026, 2, 5)] });
  });
});

describe('scales', () => {
  it('maps a domain onto a range, and a one-value domain to its middle', () => {
    const y = linearScale([0, 100], [200, 0]);
    expect([y(0), y(50), y(100)]).toEqual([200, 100, 0]);
    expect(linearScale([5, 5], [0, 10])(5)).toBe(5);
  });

  it('centres bands, with padding between them', () => {
    const band = bandScale(4, [0, 400], 0.2);
    expect([band.at(0), band.at(3)]).toEqual([50, 350]);
    expect(band.width).toBe(80);
  });
});
