import { describe, expect, it } from 'vitest';

import { idLike, suggestChart } from '../model/suggest';
import { COLUMN_SETS } from './fixtures';

// CHART-1 (WP 5.15 plan §2.2): the chart suggested from a result's column kinds and names, never its rows. The golden
// file holds every fixture's suggestion; a change to the rules shows there for review.

describe('suggestChart', () => {
  it('suggests sensible charts for time-series, categorical and scatter results (golden)', async () => {
    const suggested = Object.fromEntries(
      Object.entries(COLUMN_SETS).map(([name, columns]) => [name, suggestChart(columns)]),
    );
    await expect(`${JSON.stringify(suggested, null, 2)}\n`).toMatchFileSnapshot('./golden/suggest.json');
  });

  it('draws a line over a time column, and bars with sum over a category', () => {
    expect(suggestChart(COLUMN_SETS['orders (postgres)'] ?? [])).toEqual({
      type: 'line',
      x: 'ordered_at',
      series: [{ column: 'total', aggregate: 'none' }],
    });
    expect(suggestChart(COLUMN_SETS['status counts (sqlite)'] ?? [])).toEqual({
      type: 'bar',
      x: 'status',
      series: [{ column: 'count', aggregate: 'sum' }],
    });
  });

  it('counts a category with no number, and scatters two numbers', () => {
    expect(suggestChart(COLUMN_SETS['only a category'] ?? [])).toEqual({
      type: 'bar',
      x: 'country',
      series: [{ column: 'country', aggregate: 'count' }],
    });
    expect(suggestChart(COLUMN_SETS['measurements (mysql)'] ?? [])).toEqual({
      type: 'scatter',
      x: 'height',
      series: [{ column: 'weight', aggregate: 'none' }],
    });
  });

  it('never makes an id a series, keeps at most five series, and suggests nothing without a chartable column', () => {
    expect(suggestChart(COLUMN_SETS['ids and json only'] ?? [])).toBeNull();
    expect(suggestChart(COLUMN_SETS['six numbers by day'] ?? [])?.series.map((s) => s.column)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
    ]);
  });
});

describe('idLike', () => {
  it('knows the usual id names, and leaves the words that only end in "id"', () => {
    for (const name of ['id', 'ID', 'Id', 'customer_id', 'USER_ID', 'customerId', 'orderID'])
      expect(idLike(name), name).toBe(true);
    for (const name of ['idea', 'paid', 'valid', 'rapid', 'width', 'ids_total'])
      expect(idLike(name), name).toBe(false);
  });
});
