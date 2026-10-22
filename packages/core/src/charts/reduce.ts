import { setImmediate as yieldToLoop } from 'node:timers/promises';

import { CHART_CATEGORIES_MAX, suiteError, type CellValue, type ChartData, type ChartSpec } from '@suite/contracts';
import {
  addRow,
  axisOf,
  chartProblem,
  chartProblemError,
  newTallies,
  pointsPerSeries,
  tallyValue,
  toCategory,
  toNumber,
  toTime,
  type ChartAggregate,
  type Tally,
} from '@suite/sql-tools';

import type { ResultStore } from '../services';
import { XRanges } from './ranges';

// chart.data (WP 5.15 plan §2.3): a chart's points, reduced here from every row of a complete result so rows never
// cross to the renderer. It reads the result once, in windows of WINDOW_ROWS through `iterate`, which yields to the
// event loop before each read; this yields again before working through a window, so no task both reads and works
// (each takes a few ms), and the core's event loop never stalls on a large result. It holds at most the budget
// (CHART_POINTS_MAX shared among the series, or CHART_CATEGORIES_MAX categories) whatever the row count:
// - a category axis keeps categories in the order rows first show them, folding later ones into `other`;
// - a line or area keeps each x range's lowest and highest point once the points don't fit (`minMax`); the ranges
//   grow as x values arrive (ranges.ts), so no first pass is needed for the x range;
// - a scatter keeps every n-th row (`every`);
// - an aggregate groups exact x values, or equal x ranges when there are more distinct values than fit (`ranges`).

/** Rows per window: reading one from the spill file, or working through it, takes a few ms. */
export const WINDOW_ROWS = 2_000;

type Store = Pick<ResultStore, 'info' | 'iterate'>;
type Point = { x: number; ys: (number | null)[] };

const byX = (a: Point, b: Point): number => a.x - b.x;

export async function chartData(store: Store, resultId: string, spec: ChartSpec, signal: AbortSignal): Promise<ChartData> {
  const info = store.info(resultId);
  if (!info.complete) throw chartProblemError({ reason: 'incomplete' });
  const problem = chartProblem(info.columns, spec);
  if (problem) throw chartProblemError(problem);

  const index = (name: string): number => info.columns.findIndex((c) => c.name === name);
  const xIndex = spec.x === null ? -1 : index(spec.x);
  const axis = axisOf(spec.type, info.columns[xIndex] ?? null);
  const seriesIndexes = spec.series.map((s) => index(s.column));
  const aggregates: ChartAggregate[] = spec.series.map((s) => s.aggregate);
  const perSeries = pointsPerSeries(spec.series.length);
  const rows = info.rowCount;
  let skipped = 0;

  /** Calls `visit` for every row in order, a window at a time; `iterate` yields to the event loop between windows. */
  async function pass(visit: (row: readonly CellValue[], at: number) => void): Promise<void> {
    if (signal.aborted) throw suiteError('CANCELLED', 'Chart cancelled');
    let at = 0;
    for await (const window of store.iterate(resultId, WINDOW_ROWS)) {
      // The store read this window in this task; working through it waits for the next.
      await yieldToLoop();
      if (signal.aborted) throw suiteError('CANCELLED', 'Chart cancelled');
      for (const row of window) visit(row, at++);
    }
  }
  // A row's series cells, and their numbers, in arrays reused for every row (a million rows shouldn't mean two million
  // arrays): whoever keeps them copies them.
  const cells = seriesIndexes.map((): CellValue => null);
  const numbers = seriesIndexes.map((): number | null => null);
  const cellsOf = (row: readonly CellValue[]): CellValue[] => {
    for (let i = 0; i < cells.length; i++) cells[i] = row[seriesIndexes[i] ?? -1] ?? null;
    return cells;
  };
  const numbersOf = (row: readonly CellValue[]): (number | null)[] => {
    for (let i = 0; i < numbers.length; i++) numbers[i] = toNumber(row[seriesIndexes[i] ?? -1] ?? null);
    return numbers;
  };
  const hasValue = (cells: readonly CellValue[]): boolean =>
    cells.some((cell, i) => (aggregates[i] === 'count' ? cell !== null : toNumber(cell) !== null));
  const answer = (rest: Pick<ChartData, 'categories' | 'series' | 'other' | 'sampling'>): ChartData => ({
    axis,
    ...rest,
    rows,
    skipped,
  });

  if (axis === 'category') {
    const labelOf = (row: readonly CellValue[], at: number): string | null =>
      xIndex < 0 ? String(at + 1) : toCategory(row[xIndex] ?? null);
    if (aggregates[0] === 'none') {
      // Each row is its own bar: the first CHART_CATEGORIES_MAX rows with a value.
      const categories: (string | null)[] = [];
      const ys: (number | null)[][] = aggregates.map(() => []);
      let kept = 0;
      await pass((row, at) => {
        const values = numbersOf(row);
        if (values.every((v) => v === null)) return void (skipped += 1);
        kept += 1;
        if (categories.length >= CHART_CATEGORIES_MAX) return;
        categories.push(labelOf(row, at));
        values.forEach((v, i) => ys[i]?.push(v));
      });
      return answer({
        categories,
        series: ys.map((y) => ({ xs: [], ys: y })),
        other: null,
        sampling: kept > CHART_CATEGORIES_MAX ? { kind: 'firstRows', rows: CHART_CATEGORIES_MAX } : null,
      });
    }
    const groups = new Map<string | null, Tally[]>();
    const rest = newTallies(aggregates.length);
    let restRows = 0;
    await pass((row, at) => {
      const label = labelOf(row, at);
      const known = groups.get(label);
      const folded = known === undefined && groups.size >= CHART_CATEGORIES_MAX;
      const tallies = known ?? (folded ? rest : newTallies(aggregates.length));
      if (!addRow(tallies, cellsOf(row), aggregates)) return void (skipped += 1);
      if (folded) restRows += 1;
      else if (known === undefined) groups.set(label, tallies);
    });
    const valuesOf = (tallies: readonly Tally[]): (number | null)[] => aggregates.map((a, i) => tallyValue(tallies[i], a));
    return answer({
      categories: [...groups.keys()],
      series: aggregates.map((a, i) => ({ xs: [], ys: [...groups.values()].map((t) => tallyValue(t[i], a)) })),
      other: restRows === 0 ? null : { rows: restRows, ys: valuesOf(rest) },
      sampling: null,
    });
  }

  const xOf = (row: readonly CellValue[], at: number): number | null => {
    if (axis === 'row') return at + 1;
    const cell = row[xIndex] ?? null;
    return axis === 'time' ? toTime(cell) : toNumber(cell);
  };
  const shared = (points: readonly Point[]): ChartData['series'] =>
    aggregates.map((_, i) => ({ xs: points.map((p) => p.x), ys: points.map((p) => p.ys[i] ?? null) }));
  const span = (xs: Iterable<number>): [number, number] => {
    let [lo, hi] = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const x of xs) [lo, hi] = [Math.min(lo, x), Math.max(hi, x)];
    return [lo, hi];
  };

  if (aggregates[0] === 'none' && spec.type === 'scatter') {
    // Every n-th row, in the result's order.
    const step = rows > perSeries ? Math.ceil(rows / perSeries) : 1;
    const points: Point[] = [];
    await pass((row, at) => {
      const x = xOf(row, at);
      const ys = numbersOf(row);
      if (x === null || ys.every((y) => y === null)) return void (skipped += 1);
      if (at % step === 0) points.push({ x, ys: [...ys] });
    });
    return answer({ categories: [], series: shared(points), other: null, sampling: step > 1 ? { kind: 'every', step } : null });
  }

  if (aggregates[0] === 'none') {
    // A line or area: every point while they fit, then each range's lowest and highest point per series.
    const count = even(Math.floor(perSeries / 2));
    const points: Point[] = [];
    // Assigned inside the pass's callback, which control-flow analysis doesn't follow.
    let ranges = null as XRanges<Extremes[]> | null;
    const place = (into: XRanges<Extremes[]>, x: number, ys: readonly (number | null)[]): void => {
      const slot = into.slot(x, () => aggregates.map(noExtremes));
      ys.forEach((y, i) => {
        const extremes = slot[i];
        if (y !== null && extremes) widen(extremes, x, y);
      });
    };
    await pass((row, at) => {
      const x = xOf(row, at);
      const ys = numbersOf(row);
      if (x === null || ys.every((y) => y === null)) return void (skipped += 1);
      if (ranges) return place(ranges, x, ys);
      points.push({ x, ys: [...ys] });
      if (points.length <= perSeries) return;
      const [lo, hi] = span(points.map((p) => p.x));
      ranges = new XRanges<Extremes[]>(count, lo, hi, (into, from) => into.forEach((e, i) => merge(e, from[i])));
      for (const point of points) place(ranges, point.x, point.ys);
      points.length = 0;
    });
    if (ranges === null)
      return answer({ categories: [], series: shared(points.sort(byX)), other: null, sampling: null });
    const slots = ranges.entries();
    const series = aggregates.map((_, i) => {
      const xs: number[] = [];
      const ys: number[] = [];
      for (const { value } of slots) {
        const e = value[i];
        if (!e || Number.isNaN(e.lowY)) continue;
        const pair: [number, number][] = e.lowX <= e.highX ? [[e.lowX, e.lowY], [e.highX, e.highY]] : [[e.highX, e.highY], [e.lowX, e.lowY]];
        for (const [x, y] of e.lowX === e.highX && e.lowY === e.highY ? pair.slice(0, 1) : pair) {
          xs.push(x);
          ys.push(y);
        }
      }
      return { xs, ys };
    });
    return answer({ categories: [], series, other: null, sampling: { kind: 'minMax', ranges: count } });
  }

  // An aggregate: exact x values while they fit, then equal x ranges.
  const count = even(perSeries);
  const exact = new Map<number, Tally[]>();
  let ranges = null as XRanges<Tally[]> | null;
  const mergeTallies = (into: Tally[], from: Tally[]): void =>
    into.forEach((t, i) => {
      t.sum += from[i]?.sum ?? 0;
      t.count += from[i]?.count ?? 0;
    });
  await pass((row, at) => {
    const x = xOf(row, at);
    const cells = cellsOf(row);
    if (x === null || !hasValue(cells)) return void (skipped += 1);
    const fresh = (): Tally[] => newTallies(aggregates.length);
    if (ranges) return void addRow(ranges.slot(x, fresh), cells, aggregates);
    const tallies = exact.get(x) ?? fresh();
    addRow(tallies, cells, aggregates);
    exact.set(x, tallies);
    if (exact.size <= perSeries) return;
    const [lo, hi] = span(exact.keys());
    ranges = new XRanges<Tally[]>(count, lo, hi, mergeTallies);
    for (const [key, tally] of exact) mergeTallies(ranges.slot(key, fresh), tally);
    exact.clear();
  });
  const groups =
    ranges === null
      ? [...exact].sort(([a], [b]) => a - b).map(([x, tallies]) => ({ x, tallies }))
      : ranges.entries().map(({ mid, value }) => ({ x: mid, tallies: value }));
  return answer({
    categories: [],
    series: aggregates.map((a, i) => ({ xs: groups.map((g) => g.x), ys: groups.map((g) => tallyValue(g.tallies[i], a)) })),
    other: null,
    sampling: ranges === null ? null : { kind: 'ranges', ranges: count },
  });
}

/** One series' lowest and highest point in a range (NaN until it has one). */
interface Extremes {
  lowX: number;
  lowY: number;
  highX: number;
  highY: number;
}

const noExtremes = (): Extremes => ({ lowX: 0, lowY: Number.NaN, highX: 0, highY: Number.NaN });

function widen(e: Extremes, x: number, y: number): void {
  if (Number.isNaN(e.lowY) || y < e.lowY) [e.lowX, e.lowY] = [x, y];
  if (Number.isNaN(e.highY) || y > e.highY) [e.highX, e.highY] = [x, y];
}

function merge(into: Extremes, from: Extremes | undefined): void {
  if (!from || Number.isNaN(from.lowY)) return;
  widen(into, from.lowX, from.lowY);
  widen(into, from.highX, from.highY);
}

/** The largest even number not above `n` (XRanges halves its ranges when it grows). */
const even = (n: number): number => Math.max(2, n - (n % 2));
