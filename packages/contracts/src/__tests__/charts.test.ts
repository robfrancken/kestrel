import { describe, expect, it } from 'vitest';

import {
  CHART_CATEGORIES_MAX,
  CHART_EXPORT_FORMATS,
  CHART_EXPORT_MAX_BYTES,
  CHART_LABEL_MAX_LENGTH,
  CHART_POINTS_MAX,
  CHART_SERIES_MAX,
  ChartDataSchema,
  CORE_METHODS,
  type ChartData,
} from '../index';

// WP 5.15 (charts from results): chart.data reduces a result to the points its chart draws, and chart.export writes the
// chart to a file the user chose.

const line = (points: number): ChartData => ({
  axis: 'number',
  categories: [],
  series: [
    {
      xs: Array.from({ length: points }, (_, i) => i),
      ys: Array.from({ length: points }, (_, i) => i * 2),
    },
  ],
  other: null,
  rows: points,
  skipped: 0,
  sampling: null,
});

const bars: ChartData = {
  axis: 'category',
  categories: ['paid', null, 'shipped'],
  series: [{ xs: [], ys: [10, null, 2.5] }],
  other: { rows: 3, ys: [7] },
  rows: 12,
  skipped: 1,
  sampling: null,
};

describe('chart.data (WP 5.15)', () => {
  const spec = CORE_METHODS['chart.data'];

  it('takes a result and a chart, and answers the points', () => {
    const params = {
      resultId: 'r1',
      chart: { type: 'bar', x: 'status', series: [{ column: 'total', aggregate: 'sum' }] },
    };
    expect(spec.params.parse(params)).toEqual(params);
    expect(spec.result.parse(bars)).toEqual(bars);
    expect(spec.impl).toBe('5.15');
  });

  it('takes CHART_POINTS_MAX points over all series, and no more', () => {
    expect(CHART_POINTS_MAX).toBe(50_000);
    expect(ChartDataSchema.safeParse(line(CHART_POINTS_MAX)).success).toBe(true);
    expect(ChartDataSchema.safeParse(line(CHART_POINTS_MAX + 1)).success).toBe(false);
    const half = line(CHART_POINTS_MAX / 2 + 1);
    const two = { ...half, series: [half.series[0], half.series[0]] };
    expect(ChartDataSchema.safeParse(two).success, 'two series past the cap together').toBe(false);
  });

  it('takes finite numbers only, with null for a missing value', () => {
    const at = (y: number | null): ChartData => ({ ...line(1), series: [{ xs: [0], ys: [y] }] });
    expect(ChartDataSchema.safeParse(at(null)).success).toBe(true);
    for (const y of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
      expect(ChartDataSchema.safeParse(at(y)).success, String(y)).toBe(false);
    expect(ChartDataSchema.safeParse({ ...line(1), series: [{ xs: [Number.NaN], ys: [1] }] }).success).toBe(
      false,
    );
  });

  it('bounds categories, their labels and the series', () => {
    expect(CHART_CATEGORIES_MAX).toBe(1_000);
    expect(CHART_LABEL_MAX_LENGTH).toBe(200);
    const labelled = (label: string): ChartData => ({ ...bars, categories: [label, null, 'shipped'] });
    expect(ChartDataSchema.safeParse(labelled('x'.repeat(CHART_LABEL_MAX_LENGTH))).success).toBe(true);
    expect(ChartDataSchema.safeParse(labelled('x'.repeat(CHART_LABEL_MAX_LENGTH + 1))).success).toBe(false);
    const many = Array.from({ length: CHART_CATEGORIES_MAX + 1 }, (_, i) => `c${i}`);
    const wide = { ...bars, categories: many, series: [{ xs: [], ys: many.map(() => 1) }] };
    expect(ChartDataSchema.safeParse(wide).success).toBe(false);
    const series = Array.from({ length: CHART_SERIES_MAX + 1 }, () => ({ xs: [], ys: [1, 2, 3] }));
    expect(ChartDataSchema.safeParse({ ...bars, series, other: null }).success).toBe(false);
  });

  it('keeps each axis consistent: x values off a category axis, one value per category on it', () => {
    const cases: [string, ChartData][] = [
      ['x values on a category axis', { ...bars, series: [{ xs: [1, 2, 3], ys: [1, 2, 3] }] }],
      ['fewer values than categories', { ...bars, series: [{ xs: [], ys: [1, 2] }] }],
      ['other off a category axis', { ...line(2), other: { rows: 1, ys: [1] } }],
      ['other with a value per missing series', { ...bars, other: { rows: 1, ys: [] } }],
      ['categories off a category axis', { ...line(2), categories: ['a'] }],
      ['xs and ys of different lengths', { ...line(2), series: [{ xs: [1, 2], ys: [1] }] }],
    ];
    for (const [what, data] of cases) expect(ChartDataSchema.safeParse(data).success, what).toBe(false);
  });

  it('says how the points were thinned', () => {
    const sampled: ChartData['sampling'][] = [
      { kind: 'minMax', ranges: 25_000 },
      { kind: 'every', step: 20 },
      { kind: 'ranges', ranges: 50_000 },
      { kind: 'firstRows', rows: 1_000 },
    ];
    for (const sampling of sampled)
      expect(ChartDataSchema.safeParse({ ...line(3), sampling }).success, sampling?.kind).toBe(true);
    expect(ChartDataSchema.safeParse({ ...line(3), sampling: { kind: 'every', step: 0 } }).success).toBe(
      false,
    );
    expect(ChartDataSchema.safeParse({ ...line(3), sampling: { kind: 'random' } }).success).toBe(false);
  });
});

describe('chart.export (WP 5.15)', () => {
  const spec = CORE_METHODS['chart.export'];
  const svg = { path: '/Users/me/chart.svg', format: 'svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' };

  it('writes SVG or PNG to an absolute path whose extension names the format', () => {
    expect(CHART_EXPORT_FORMATS).toEqual(['svg', 'png']);
    expect(spec.params.parse(svg)).toEqual(svg);
    expect(spec.params.safeParse({ path: 'C:\\Users\\me\\Chart.PNG', format: 'png', data: 'iVBORw0KGgo=' }).success).toBe(
      true,
    );
    expect(spec.result.parse(null)).toBeNull();
    expect(spec.impl).toBe('5.15');
  });

  it('refuses another format, a relative path, a mismatched extension, a PNG not in base64 and too much data', () => {
    const cases: [string, object][] = [
      ['a diagram format', { format: 'mmd', path: '/Users/me/chart.mmd' }],
      ['a relative path', { path: 'chart.svg' }],
      ['another extension', { path: '/Users/me/chart.png' }],
      ['a PNG that is not base64', { path: '/Users/me/chart.png', format: 'png', data: 'not base64!' }],
      ['too much data', { data: 'é'.repeat(CHART_EXPORT_MAX_BYTES / 2 + 1) }],
    ];
    for (const [what, patch] of cases)
      expect(spec.params.safeParse({ ...svg, ...patch }).success, what).toBe(false);
  });
});
