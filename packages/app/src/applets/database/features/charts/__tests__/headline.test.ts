import type { ChartData, ChartSpec } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { chartHeadline } from '../composables/headline';

// UI-27 (board NebCharts): the big number over the chart, and its change badge.

const spec = (aggregate: 'none' | 'sum' | 'avg' | 'count'): ChartSpec =>
  ({ type: 'bar', x: 'month', series: [{ column: 'total', aggregate }] }) as unknown as ChartSpec;

const data = (ys: (number | null)[], axis: ChartData['axis'] = 'category'): ChartData => ({
  axis,
  categories: ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'].slice(0, ys.length),
  series: [{ xs: [], ys }],
  other: null,
  rows: ys.length,
  skipped: 0,
  sampling: null,
});

describe('chartHeadline', () => {
  it('totals a sum, and says how the last category moved', () => {
    const headline = chartHeadline(spec('sum'), data([31, 36, 29, 41, 43, 48]));
    expect(headline?.total).toBe(228);
    expect(headline?.change?.at).toBe('Nov');
    expect(headline?.change?.ratio).toBeCloseTo(5 / 43);
  });

  it('has no headline for averages or raw values', () => {
    expect(chartHeadline(spec('avg'), data([1, 2]))).toBeNull();
    expect(chartHeadline(spec('none'), data([1, 2]))).toBeNull();
  });

  it('has no change with one category, a missing value, or a numeric axis', () => {
    expect(chartHeadline(spec('count'), data([5]))?.change).toBeNull();
    expect(chartHeadline(spec('count'), data([5, null]))?.change).toBeNull();
    expect(chartHeadline(spec('count'), data([5, 6], 'number' as ChartData['axis']))?.change).toBeNull();
  });
});
