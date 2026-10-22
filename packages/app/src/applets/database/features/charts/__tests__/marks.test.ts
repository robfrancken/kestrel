import { describe, expect, it } from 'vitest';

import { areaPath, barPath, distinctPixels, dotsPath, linePath, perPixel, pieSlices } from '../plot/marks';
import { SERIES_STYLES } from '../plot/styles';

// WP 5.15 plan §2.5: the marks, as SVG path data. A missing value is NaN in the coordinate arrays.

const pts = (...xy: number[]): Float64Array => Float64Array.from(xy);
const noBadNumbers = (path: string): void => expect(path).not.toMatch(/NaN|Infinity/);

describe('marks', () => {
  it('breaks a line at a missing value, starting a new subpath after it', () => {
    expect(linePath(pts(0, 10, 5, 20, 10, Number.NaN, 15, 30, 20, 40))).toBe('M0 10L5 20M15 30L20 40');
    expect(linePath(pts(Number.NaN, 1))).toBe('');
  });

  it('closes each run of an area down to its baseline', () => {
    expect(areaPath(pts(0, 10, 5, 20, 10, Number.NaN, 15, 30), 50)).toBe('M0 50L0 10L5 20L5 50ZM15 50L15 30L15 50Z');
  });

  it('rounds only the data end of a bar: the top above the baseline, the bottom below it', () => {
    const up = barPath([{ x: 0, y: 20, width: 10, base: 100 }], 4);
    expect(up).toBe('M0 100V24Q0 20 4 20H6Q10 20 10 24V100Z');
    const down = barPath([{ x: 0, y: 140, width: 10, base: 100 }], 4);
    expect(down).toBe('M0 100V136Q0 140 4 140H6Q10 140 10 136V100Z');
    expect(barPath([{ x: 0, y: 100, width: 10, base: 100 }], 4)).toBe('');
    expect(barPath([{ x: 0, y: 99, width: 2, base: 100 }], 4)).toBe('M0 100V100Q0 99 1 99H1Q2 99 2 100V100Z');
  });

  it('draws a symbol per point, skipping missing ones, for every series style', () => {
    for (const { symbol } of SERIES_STYLES) {
      const path = dotsPath(pts(10, 10, Number.NaN, 5, 20, 20), symbol, 8);
      expect(path.match(/M/g)?.length ?? 0, symbol).toBeGreaterThanOrEqual(2);
      noBadNumbers(path);
    }
  });

  it('never writes NaN or Infinity into a path', () => {
    for (const path of [
      linePath(pts(Number.NaN, Number.NaN, 1, Number.POSITIVE_INFINITY)),
      areaPath(pts(1, Number.NaN), 0),
      barPath([{ x: Number.NaN, y: 1, width: 2, base: 3 }], 4),
    ])
      noBadNumbers(path);
  });
});

describe('drawing at most what pixels show', () => {
  it('keeps the first, lowest, highest and last point of each pixel column, in order, and every gap', () => {
    const xy = pts(0.1, 5, 0.2, 9, 0.3, 1, 0.4, 4, 0.5, 6, 1.2, 3, Number.NaN, Number.NaN, 2.5, 7);
    expect(Array.from(perPixel(xy))).toEqual([0.1, 5, 0.2, 9, 0.3, 1, 0.5, 6, 1.2, 3, Number.NaN, Number.NaN, 2.5, 7]);
  });

  it('draws 50,000 points in at most four per pixel column', () => {
    const xy = new Float64Array(100_000);
    for (let i = 0; i < 50_000; i++) [xy[2 * i], xy[2 * i + 1]] = [(i / 50_000) * 600, (i * 7_919) % 300];
    expect(perPixel(xy).length / 2).toBeLessThanOrEqual(4 * 600);
  });

  it('keeps one scatter point per pixel', () => {
    expect(Array.from(distinctPixels(pts(1, 1, 1.2, 0.9, 5, 5, Number.NaN, 1, 1.4, 1.3)))).toEqual([1, 1, 5, 5]);
  });
});

describe('pieSlices', () => {
  const box = { x: 0, y: 0, width: 200, height: 200 };

  it('keeps the five largest slices, clockwise from the top, and folds the rest into Other', () => {
    const values = [5, 80, 10, 3, 40, 20, 1, 2];
    const labels = values.map((_, i) => `c${i}`);
    const { slices, excluded } = pieSlices(values, labels, null, box);
    expect(slices.map((s) => s.label)).toEqual(['c1', 'c4', 'c5', 'c2', 'c0', null]);
    expect(slices.map((s) => s.style)).toEqual([0, 1, 2, 3, 4, 'other']);
    expect(slices.at(-1)?.value).toBe(6);
    expect(slices.reduce((n, s) => n + s.share, 0)).toBeCloseTo(1);
    expect(excluded).toBe(0);
    for (const slice of slices) noBadNumbers(slice.path);
  });

  it("adds the core's folded rows to Other, and leaves out zero, negative and missing values", () => {
    const { slices, excluded } = pieSlices([10, 0, -5, null, 30], ['a', 'b', 'c', 'd', 'e'], 60, box);
    expect(slices.map((s) => [s.label, s.value])).toEqual([
      ['e', 30],
      ['a', 10],
      [null, 60],
    ]);
    expect(excluded).toBe(3);
  });

  it('draws one value as a whole circle', () => {
    const { slices } = pieSlices([7], ['all'], null, box);
    expect(slices).toHaveLength(1);
    expect(slices[0]?.share).toBe(1);
    noBadNumbers(slices[0]?.path ?? '');
  });
});
