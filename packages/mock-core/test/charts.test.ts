import { CHART_CATEGORIES_MAX, CHART_POINTS_MAX, type ChartData, type ChartSpec } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { arrayRows } from '../src/runtime/results';
import type { MockCore } from '../src/testing';
import { ids, open, record, setup, until } from './helpers';

// chart.data (WP 5.15 plan §2.9): the shared chart rules and refusals, reading the result in windows and yielding
// between them. `-- mock:rows=N` rows are (id, name 'row N', amount decimal, created_at on 28 days, active = i % 3 != 0).

let mock: MockCore;
let core: CoreClient;
let close: () => void;
beforeEach(async () => {
  ({ mock, core, close } = setup());
  await open(core, ids.localSqlite);
});
afterEach(() => close());

/** Runs `-- mock:rows=N` and answers its finished result's id. */
async function generic(rows: number): Promise<string> {
  const opened = record(core, ['query.resultOpened']);
  const finished = record(core, ['query.runFinished']);
  await core.query.run({
    connectionId: ids.localSqlite,
    sessionKey: 'tab:chart',
    sql: `-- mock:rows=${rows}\nSELECT 1`,
    sqlOffset: 0,
  });
  await until(() => finished.length > 0, 60_000);
  const result = opened[0]?.payload.result;
  if (!result) throw new Error('No result opened');
  return result.resultId;
}

const chart = (patch: Partial<ChartSpec>): ChartSpec => ({
  type: 'line',
  x: 'id',
  series: [{ column: 'amount', aggregate: 'none' }],
  ...patch,
});

const points = (data: ChartData): number => data.series.reduce((n, s) => n + s.ys.length, 0);

describe('chart.data on a category axis', () => {
  it('sums each category in the order rows first show it', async () => {
    const resultId = await generic(6);
    const data = await core.chart.data({
      resultId,
      chart: chart({ type: 'bar', x: 'active', series: [{ column: 'id', aggregate: 'sum' }] }),
    });
    expect(data).toMatchObject({ axis: 'category', categories: ['false', 'true'], other: null, rows: 6, skipped: 0 });
    expect(data.series).toEqual([{ xs: [], ys: [1 + 4, 2 + 3 + 5 + 6] }]);
  });

  it('averages and counts, and answers null for a category with nothing to average', async () => {
    const resultId = mock.state.results.create({
      connectionId: ids.localSqlite,
      engine: 'sqlite',
      runId: null,
      statementIndex: null,
      columns: [
        { name: 'kind', typeName: 'text', kind: 'text', nullable: true, source: null },
        { name: 'n', typeName: 'real', kind: 'number', nullable: true, source: null },
      ],
      rows: arrayRows([
        ['a', 2],
        [null, 4],
        ['a', 6],
        ['b', null],
        ['b', null],
      ]),
      visible: 5,
      complete: true,
    }).resultId;
    const avg = await core.chart.data({
      resultId,
      chart: chart({ type: 'bar', x: 'kind', series: [{ column: 'n', aggregate: 'avg' }] }),
    });
    expect(avg).toMatchObject({ categories: ['a', null], series: [{ xs: [], ys: [4, 4] }], skipped: 2 });
    const count = await core.chart.data({
      resultId,
      chart: chart({ type: 'bar', x: 'kind', series: [{ column: 'kind', aggregate: 'count' }] }),
    });
    expect(count).toMatchObject({ categories: ['a', 'b'], series: [{ xs: [], ys: [2, 2] }], skipped: 1 });
  });

  it('folds the categories past CHART_CATEGORIES_MAX into other', async () => {
    const resultId = await generic(1_200);
    const data = await core.chart.data({
      resultId,
      chart: chart({ type: 'bar', x: 'name', series: [{ column: 'id', aggregate: 'count' }] }),
    });
    expect(data.categories).toHaveLength(CHART_CATEGORIES_MAX);
    expect(data.categories[0]).toBe('row 1');
    expect(data.other).toEqual({ rows: 200, ys: [200] });
    expect(data.sampling).toBeNull();
  });

  it('keeps the first CHART_CATEGORIES_MAX rows when nothing aggregates, labelling rows by number without x', async () => {
    const resultId = await generic(1_200);
    const data = await core.chart.data({
      resultId,
      chart: chart({ type: 'bar', x: null, series: [{ column: 'amount', aggregate: 'none' }] }),
    });
    expect(data.categories).toHaveLength(CHART_CATEGORIES_MAX);
    expect(data.categories.slice(0, 2)).toEqual(['1', '2']);
    expect(data.sampling).toEqual({ kind: 'firstRows', rows: CHART_CATEGORIES_MAX });
    expect(data.other).toBeNull();
  });
});

describe('chart.data on a continuous axis', () => {
  it('answers every point, sorted by x for a line', async () => {
    const resultId = await generic(100);
    const data = await core.chart.data({ resultId, chart: chart({ x: 'amount', series: [{ column: 'id', aggregate: 'none' }] }) });
    expect(data.axis).toBe('number');
    expect(points(data)).toBe(100);
    const xs = data.series[0]?.xs ?? [];
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
    expect(data.sampling).toBeNull();
  });

  it('places times by their wall-clock text and groups exact x values', async () => {
    const resultId = await generic(100);
    const data = await core.chart.data({
      resultId,
      chart: chart({ x: 'created_at', series: [{ column: 'amount', aggregate: 'count' }] }),
    });
    expect(data.axis).toBe('time');
    expect(data.series[0]?.xs).toHaveLength(28);
    expect(data.series[0]?.xs[0]).toBe(Date.UTC(2026, 8, 1, 10));
    expect(data.series[0]?.ys.reduce<number>((n, y) => n + (y ?? 0), 0)).toBe(100);
  });

  it('thins past CHART_POINTS_MAX, sharing the points among the series', async () => {
    const resultId = await generic(60_000);
    const data = await core.chart.data({
      resultId,
      chart: chart({
        type: 'scatter',
        series: [
          { column: 'amount', aggregate: 'none' },
          { column: 'id', aggregate: 'none' },
        ],
      }),
    });
    expect(points(data)).toBeLessThanOrEqual(CHART_POINTS_MAX);
    expect(data.sampling).toEqual({ kind: 'every', step: Math.ceil(60_000 / (CHART_POINTS_MAX / 2)) });
    expect(data.rows).toBe(60_000);
  });

  it('reads 1,000,000 rows in windows, yielding to the event loop between them', { timeout: 60_000 }, async () => {
    const resultId = await generic(1_000_000);
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 5);
    try {
      const data = await core.chart.data({ resultId, chart: chart({}) });
      expect(points(data)).toBeLessThanOrEqual(CHART_POINTS_MAX);
      expect(data.sampling?.kind).toBe('every');
    } finally {
      clearInterval(timer);
    }
    expect(ticks).toBeGreaterThan(0);
  });
});

describe('chart.data refusals', () => {
  it('refuses a chart the result cannot draw, naming the reason', async () => {
    const resultId = await generic(3);
    const cases: [Partial<ChartSpec>, object][] = [
      [{ x: 'tax' }, { reason: 'unknownColumn', column: 'tax' }],
      [{ series: [{ column: 'name', aggregate: 'sum' }] }, { reason: 'notNumeric', column: 'name' }],
      [
        { series: [{ column: 'amount', aggregate: 'none' }, { column: 'id', aggregate: 'sum' }] },
        { reason: 'mixedAggregates' },
      ],
    ];
    for (const [patch, data] of cases)
      await expect(core.chart.data({ resultId, chart: chart(patch) })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data,
      });
  });

  it('refuses a result still loading, and an unknown one', async () => {
    const loading = mock.state.results.create({
      connectionId: ids.localSqlite,
      engine: 'sqlite',
      runId: null,
      statementIndex: null,
      columns: [{ name: 'id', typeName: 'int', kind: 'number', nullable: false, source: null }],
      rows: arrayRows([[1]]),
      visible: 1,
      complete: false,
    }).resultId;
    await expect(
      core.chart.data({ resultId: loading, chart: chart({ x: null, series: [{ column: 'id', aggregate: 'none' }] }) }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'incomplete' } });
    await expect(core.chart.data({ resultId: 'no-such-result', chart: chart({}) })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('stops when the request is cancelled', async () => {
    const resultId = await generic(200_000);
    const controller = new AbortController();
    const pending = core.chart.data({ resultId, chart: chart({}) }, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});
