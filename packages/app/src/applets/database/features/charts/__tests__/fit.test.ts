import type { ChartSpec } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { allowedTypes, fitSpec, seriesLimit, seriesOptions, xOptions } from '../model/fit';
import { readViewState } from '../types';
import { col, COLUMN_SETS } from './fixtures';

// WP 5.15 plan §2.2: whether a saved chart still fits a new result, which types and columns the configuration offers,
// and the tab state read back from the payload.

const orders = COLUMN_SETS['orders (postgres)'] ?? [];
const spec = (patch: Partial<ChartSpec>): ChartSpec => ({
  type: 'line',
  x: 'ordered_at',
  series: [{ column: 'total', aggregate: 'none' }],
  ...patch,
});

describe('fitSpec', () => {
  it('keeps a chart that fits the result', () => {
    expect(fitSpec(spec({}), orders)).toEqual(spec({}));
  });

  it('answers null for a missing column, and for a sum of text', () => {
    expect(fitSpec(spec({ x: 'created' }), orders)).toBeNull();
    expect(fitSpec(spec({ series: [{ column: 'notes', aggregate: 'sum' }] }), orders)).toBeNull();
  });

  it("gives every series the first one's aggregation when they were mixed", () => {
    const mixed = spec({
      type: 'bar',
      x: 'status',
      series: [
        { column: 'total', aggregate: 'sum' },
        { column: 'id', aggregate: 'none' },
      ],
    });
    expect(fitSpec(mixed, orders)?.series.map((s) => s.aggregate)).toEqual(['sum', 'sum']);
  });

  it('refuses a pie of two series or without x, and more series than the type takes', () => {
    expect(fitSpec(spec({ type: 'pie', x: null }), orders)).toBeNull();
    expect(
      fitSpec(spec({ type: 'pie', x: 'status', series: [{ column: 'total', aggregate: 'sum' }, { column: 'id', aggregate: 'sum' }] }), orders),
    ).toBeNull();
    const six = spec({ series: Array.from({ length: 6 }, () => ({ column: 'total', aggregate: 'none' as const })) });
    expect(fitSpec(six, orders)).toBeNull();
    expect(seriesLimit('line')).toBe(5);
    expect(seriesLimit('scatter')).toBe(3);
    expect(seriesLimit('pie')).toBe(1);
  });
});

describe('the configuration’s choices', () => {
  it('enables the types the chart fits: pie needs one series and x, scatter takes three series', () => {
    const two = spec({ series: [{ column: 'total', aggregate: 'none' }, { column: 'id', aggregate: 'none' }] });
    expect(allowedTypes(two, orders)).toEqual({ bar: true, line: true, area: true, scatter: true, pie: false });
    const four = spec({ series: Array.from({ length: 4 }, () => ({ column: 'total', aggregate: 'none' as const })) });
    expect(allowedTypes(four, orders).scatter).toBe(false);
  });

  it('offers chartable columns for x (and the row number, except for a pie), each name once', () => {
    const columns = [col('n', 'number'), col('n', 'text'), col('doc', 'json'), col('day', 'date')];
    expect(xOptions('line', columns)).toEqual([null, 'n', 'day']);
    expect(xOptions('pie', columns)).toEqual(['n', 'day']);
  });

  it('offers numbers as series for sum, avg and none, and any column for count', () => {
    expect(seriesOptions('sum', orders)).toEqual(['id', 'customer_id', 'total']);
    expect(seriesOptions('count', orders)).toEqual(orders.map((c) => c.name));
  });
});

describe('readViewState', () => {
  it('reads a state it wrote, and falls back to the default for anything else', () => {
    const state = { version: 1, spec: spec({}), statementIndex: 2, show: 'data' } as const;
    expect(readViewState(JSON.parse(JSON.stringify(state)))).toEqual(state);
    const fallback = { version: 1, spec: null, statementIndex: null, show: 'chart' };
    for (const odd of [
      null,
      'x',
      { ...state, version: 2 },
      { ...state, spec: { type: 'donut', x: null, series: [] } },
      { ...state, spec: 'line' },
      { ...state, show: 'grid' },
      { ...state, statementIndex: -1 },
    ])
      expect(readViewState(odd), JSON.stringify(odd)).toEqual(fallback);
  });
});
