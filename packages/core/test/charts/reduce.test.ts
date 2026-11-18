import { CHART_CATEGORIES_MAX, CHART_POINTS_MAX, type CellValue, type ChartData, type ChartSpec, type ColumnMeta } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { chartData } from '#core/charts/reduce';
import { column, origin, testStore, type TestStore } from '../results/helpers';

// chart.data (WP 5.15 plan §2.3, Task 3.1): the points a chart of a complete result draws, reduced in the core from
// every row, in a pass or two over `iterate`, holding at most the budget whatever the row count. Each case runs on a
// result that stays in memory and on one that spills, with the same answer.

let t: TestStore | null = null;
afterEach(() => {
  t?.dispose();
  t = null;
});

function storeOf(): TestStore['store'] {
  if (!t) throw new Error('No result store yet');
  return t.store;
}

/** A complete result of `rows` in a store that keeps `memoryRows` in memory before it spills. */
async function result(columns: ColumnMeta[], rows: CellValue[][], memoryRows = 1_000_000): Promise<string> {
  t?.dispose();
  t = testStore({ memoryRows });
  const w = t.store.create({ columns, runId: null, statementIndex: null, origin });
  for (let i = 0; i < rows.length; i += 10_000) await w.append(rows.slice(i, i + 10_000));
  w.complete({ truncated: false });
  return w.id;
}

const chart = (spec: Partial<ChartSpec>): ChartSpec => ({
  type: 'line',
  x: 'x',
  series: [{ column: 'y', aggregate: 'none' }],
  ...spec,
});

const run = (resultId: string, spec: ChartSpec, signal = new AbortController().signal): Promise<ChartData> =>
  chartData(storeOf(), resultId, spec, signal);

const xy = [column('x', 'number'), column('y', 'number')];
const catN = [column('cat', 'text'), column('n', 'number')];
const range = (n: number, row: (i: number) => CellValue[]): CellValue[][] => Array.from({ length: n }, (_, i) => row(i));

/** Both tiers: one result held in memory, one spilled. */
const TIERS = [
  ['in memory', 1_000_000],
  ['spilled', 10],
] as const;

describe.each(TIERS)('chart.data on a category axis (%s)', (_tier, memoryRows) => {
  it('sums each category in the order rows first show it', async () => {
    const id = await result(catN, [['b', 1], ['a', 2], ['b', 3]], memoryRows);
    const data = await run(id, chart({ type: 'bar', x: 'cat', series: [{ column: 'n', aggregate: 'sum' }] }));
    expect(data).toEqual({
      axis: 'category',
      categories: ['b', 'a'],
      series: [{ xs: [], ys: [4, 2] }],
      other: null,
      rows: 3,
      skipped: 0,
      sampling: null,
    });
  });

  it('averages and counts; NULL is a category; avg is null where nothing averages', async () => {
    const id = await result(catN, [['a', 2], ['a', null], [null, 6], ['b', null]], memoryRows);
    const data = await run(
      id,
      chart({
        type: 'bar',
        x: 'cat',
        series: [
          { column: 'n', aggregate: 'avg' },
          { column: 'cat', aggregate: 'count' },
        ],
      }),
    );
    expect(data.categories).toEqual(['a', null, 'b']);
    expect(data.series).toEqual([
      { xs: [], ys: [2, 6, null] },
      { xs: [], ys: [2, 0, 1] },
    ]);
  });

  it('folds the rows of categories past CHART_CATEGORIES_MAX into other, with the right sum and average', async () => {
    const rows = range(CHART_CATEGORIES_MAX + 200, (i) => [`c${i}`, 1]);
    rows.push([`c${CHART_CATEGORIES_MAX + 100}`, 5]);
    const id = await result(catN, rows, memoryRows);
    const sum = await run(id, chart({ type: 'bar', x: 'cat', series: [{ column: 'n', aggregate: 'sum' }] }));
    expect(sum.categories).toHaveLength(CHART_CATEGORIES_MAX);
    expect(sum.other).toEqual({ rows: 201, ys: [205] });
    const avg = await run(id, chart({ type: 'bar', x: 'cat', series: [{ column: 'n', aggregate: 'avg' }] }));
    expect(avg.other?.ys[0]).toBeCloseTo(205 / 201);
  });

  it('keeps the first CHART_CATEGORIES_MAX rows without an aggregate, labelled by row number without x', async () => {
    const id = await result(xy, range(1_500, (i) => [i, i * 2]), memoryRows);
    const data = await run(id, chart({ type: 'bar', x: null, series: [{ column: 'y', aggregate: 'none' }] }));
    expect(data.categories).toHaveLength(CHART_CATEGORIES_MAX);
    expect(data.categories.slice(0, 3)).toEqual(['1', '2', '3']);
    expect(data.series[0]?.ys.slice(0, 3)).toEqual([0, 2, 4]);
    expect(data.sampling).toEqual({ kind: 'firstRows', rows: CHART_CATEGORIES_MAX });
  });

  it('charts a sorted view in its order', async () => {
    const id = await result(catN, [['a', 1], ['b', 2], ['c', 3]], memoryRows);
    const view = await storeOf().view(id, [{ column: 'n', direction: 'desc' }], null);
    const data = await run(view.resultId, chart({ type: 'bar', x: 'cat', series: [{ column: 'n', aggregate: 'sum' }] }));
    expect(data.categories).toEqual(['c', 'b', 'a']);
  });
});

describe.each(TIERS)('chart.data on a continuous axis (%s)', (_tier, memoryRows) => {
  it('answers every point when they fit: sorted by x for a line, in result order for a scatter', async () => {
    const id = await result(xy, [[3, 30], [1, 10], [2, 20], [1, 11]], memoryRows);
    expect((await run(id, chart({}))).series).toEqual([{ xs: [1, 1, 2, 3], ys: [10, 11, 20, 30] }]);
    expect((await run(id, chart({ type: 'scatter' }))).series).toEqual([{ xs: [3, 1, 2, 1], ys: [30, 10, 20, 11] }]);
    const rows = await run(id, chart({ x: null }));
    expect(rows).toMatchObject({ axis: 'row', series: [{ xs: [1, 2, 3, 4], ys: [30, 10, 20, 11] }] });
  });

  it('places times by their wall-clock text', async () => {
    const at = (v: string): CellValue => ({ $t: 'timestamp', v, tz: true });
    const id = await result(
      [column('x', 'timestamp'), column('y', 'number')],
      [[at('2026-03-05 13:00:00+02'), 1], [at('2026-03-04 00:00:00+00'), 2]],
      memoryRows,
    );
    const data = await run(id, chart({}));
    expect(data).toMatchObject({
      axis: 'time',
      series: [{ xs: [Date.UTC(2026, 2, 4), Date.UTC(2026, 2, 5, 13)], ys: [2, 1] }],
    });
  });

  it('counts the rows it leaves out: no usable x, or no value in any series', async () => {
    const id = await result(xy, [[1, 1], [null, 2], [2, null], [3, 3]], memoryRows);
    expect(await run(id, chart({}))).toMatchObject({ rows: 4, skipped: 2, series: [{ xs: [1, 3], ys: [1, 3] }] });
  });

  it('groups exact x values when they fit, sorted', async () => {
    const id = await result(xy, [[3, 1], [1, 1], [2, 1], [1, 1]], memoryRows);
    const data = await run(id, chart({ series: [{ column: 'y', aggregate: 'sum' }] }));
    expect(data.series).toEqual([{ xs: [1, 2, 3], ys: [2, 1, 1] }]);
    expect(data.sampling).toBeNull();
  });
});

describe('chart.data past CHART_POINTS_MAX', () => {
  const ROWS = 200_000;
  const spiky = (i: number): number => (i === 123_456 ? 1e6 : i === 4_321 ? -1e6 : i % 1_000);

  it('keeps each x range’s lowest and highest point for a line, in x order, spikes included', async () => {
    const id = await result(xy, range(ROWS, (i) => [ROWS - i, spiky(i)]), 1_000);
    const data = await run(id, chart({}));
    const [series] = data.series;
    expect(data.sampling).toEqual({ kind: 'minMax', ranges: CHART_POINTS_MAX / 2 });
    expect(series?.ys.length).toBeLessThanOrEqual(CHART_POINTS_MAX);
    expect(series?.xs).toEqual([...(series?.xs ?? [])].sort((a, b) => a - b));
    expect(Math.max(...(series?.ys as number[]))).toBe(1e6);
    expect(Math.min(...(series?.ys as number[]))).toBe(-1e6);
    expect(data.rows).toBe(ROWS);
  });

  it('shares the budget among three series', async () => {
    const id = await result(
      [column('x', 'number'), column('a', 'number'), column('b', 'number'), column('c', 'number')],
      range(ROWS, (i) => [i, i, -i, i % 7]),
      1_000,
    );
    const data = await run(id, {
      type: 'area',
      x: 'x',
      series: ['a', 'b', 'c'].map((c) => ({ column: c, aggregate: 'none' as const })),
    });
    for (const s of data.series) expect(s.ys.length).toBeLessThanOrEqual(Math.floor(CHART_POINTS_MAX / 3));
    // XRanges halves its ranges as it grows, so their count is even.
    expect(data.sampling).toEqual({ kind: 'minMax', ranges: Math.floor(Math.floor(CHART_POINTS_MAX / 3) / 4) * 2 });
  });

  it('keeps every n-th row for a scatter', async () => {
    const id = await result(xy, range(ROWS, (i) => [i, i]), 1_000);
    const data = await run(id, chart({ type: 'scatter' }));
    const step = Math.ceil(ROWS / CHART_POINTS_MAX);
    expect(data.sampling).toEqual({ kind: 'every', step });
    expect(data.series[0]?.xs.slice(0, 3)).toEqual([0, step, 2 * step]);
    expect(data.series[0]?.xs).toHaveLength(ROWS / step);
  });

  it('groups x into equal ranges when there are more distinct values than fit, keeping the totals', async () => {
    const id = await result(xy, range(ROWS, (i) => [i * 0.5, 1]), 1_000);
    const data = await run(id, chart({ series: [{ column: 'y', aggregate: 'sum' }] }));
    expect(data.sampling).toEqual({ kind: 'ranges', ranges: CHART_POINTS_MAX });
    const ys = (data.series[0]?.ys ?? []) as number[];
    expect(ys.length).toBeLessThanOrEqual(CHART_POINTS_MAX);
    expect(ys.reduce((a, b) => a + b, 0)).toBe(ROWS);
    expect(data.series[0]?.xs).toEqual([...(data.series[0]?.xs ?? [])].sort((a, b) => a - b));
  });

  it('answers every point exactly when the rows with a value fit, however many rows there are', async () => {
    const id = await result(xy, range(ROWS, (i) => [i, i % 10 === 0 ? i : null]), 1_000);
    const data = await run(id, chart({}));
    expect(data.sampling).toBeNull();
    expect(data.series[0]?.xs).toHaveLength(ROWS / 10);
    expect(data.skipped).toBe(ROWS - ROWS / 10);
  });
});

describe('chart.data refusals', () => {
  it('refuses a result still loading, and a chart its columns cannot draw', async () => {
    t = testStore();
    const w = t.store.create({ columns: xy, runId: null, statementIndex: null, origin });
    await w.append([[1, 1]]);
    await expect(run(w.id, chart({}))).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'incomplete' } });
    w.complete({ truncated: false });
    await expect(run(w.id, chart({ x: 'nope' }))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unknownColumn', column: 'nope' },
    });
    await expect(run('no-such-result', chart({}))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('stops when cancelled, and when the result closes mid-read', async () => {
    const id = await result(xy, range(50_000, (i) => [i, i]), 10);
    const controller = new AbortController();
    controller.abort();
    await expect(run(id, chart({}), controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    const reading = run(id, chart({}));
    storeOf().close([id]);
    await expect(reading).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
