import {
  CHART_CATEGORIES_MAX,
  CHART_POINTS_MAX,
  suiteError,
  type CellValue,
  type ChartData,
  type ChartSpec,
} from '@suite/contracts';
import { axisOf, chartProblem, chartProblemError, toCategory, toNumber, toTime } from '@suite/sql-tools';

import type { MockState } from './state';

// chart.data (WP 5.15 plan §2.9): the core's checks, refusals and value rules (the shared sql-tools module), read in
// windows of WINDOW_ROWS with a yield between them, so the browser stays responsive on a 1,000,000-row result. A
// category axis behaves as the core's. A continuous axis groups exact x values and thins with `every` only, where the
// core keeps each x range's lowest and highest point or groups x into ranges.

const WINDOW_ROWS = 5_000;

type Aggregate = ChartSpec['series'][number]['aggregate'];

/** One series' running sum and count of values (count: non-null cells; sum and avg: numbers). */
interface Tally {
  sum: number;
  count: number;
}

const tally = (size: number): Tally[] => Array.from({ length: size }, () => ({ sum: 0, count: 0 }));

/** Adds a row's cells to its tallies; false when no series had a value. */
function add(tallies: Tally[], cells: readonly CellValue[], aggregates: readonly Aggregate[]): boolean {
  let any = false;
  cells.forEach((cell, i) => {
    const t = tallies[i];
    if (t === undefined) return;
    if (aggregates[i] === 'count') {
      if (cell === null) return;
      t.count += 1;
    } else {
      const n = toNumber(cell);
      if (n === null) return;
      t.sum += n;
      t.count += 1;
    }
    any = true;
  });
  return any;
}

/** A tally's value: its count, or its sum or average (null with nothing to add up). */
function valueOf(t: Tally | undefined, aggregate: Aggregate): number | null {
  if (t === undefined) return null;
  if (aggregate === 'count') return t.count;
  if (t.count === 0) return null;
  return aggregate === 'avg' ? t.sum / t.count : t.sum;
}

const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export async function chartData(
  mock: MockState,
  resultId: string,
  spec: ChartSpec,
  signal: AbortSignal,
): Promise<ChartData> {
  const info = mock.results.info(resultId);
  if (!info.complete)
    throw suiteError('INVALID_INPUT', 'The result is still loading', {
      hint: 'Chart it once every row has arrived.',
      data: { reason: 'incomplete' },
    });
  const problem = chartProblem(info.columns, spec);
  if (problem) throw chartProblemError(problem);

  const index = (name: string): number => info.columns.findIndex((c) => c.name === name);
  const xIndex = spec.x === null ? -1 : index(spec.x);
  const xColumn = info.columns[xIndex] ?? null;
  const axis = axisOf(spec.type, xColumn);
  const seriesIndexes = spec.series.map((s) => index(s.column));
  const aggregates = spec.series.map((s) => s.aggregate);
  const grouped = aggregates[0] !== 'none';
  const perSeries = Math.floor(CHART_POINTS_MAX / spec.series.length);
  const rows = info.rowCount;
  let skipped = 0;

  /** Calls `visit` for every row, a window at a time, yielding between windows. */
  const read = async (visit: (row: readonly CellValue[], at: number) => void): Promise<void> => {
    for (let offset = 0; offset < rows; offset += WINDOW_ROWS) {
      if (signal.aborted) throw suiteError('CANCELLED', 'Chart cancelled');
      mock.results.rows(resultId, offset, WINDOW_ROWS).forEach((row, i) => visit(row, offset + i));
      await pause();
    }
  };
  const cellsOf = (row: readonly CellValue[]): CellValue[] => seriesIndexes.map((i) => row[i] ?? null);

  if (axis === 'category') {
    const labelOf = (row: readonly CellValue[], at: number): string | null =>
      xIndex < 0 ? String(at + 1) : toCategory(row[xIndex] ?? null);
    if (!grouped) {
      // Each row is its own bar: the first CHART_CATEGORIES_MAX rows with a value.
      const categories: (string | null)[] = [];
      const ys: (number | null)[][] = spec.series.map(() => []);
      let kept = 0;
      await read((row, at) => {
        const values = cellsOf(row).map(toNumber);
        if (values.every((v) => v === null)) return void (skipped += 1);
        kept += 1;
        if (categories.length >= CHART_CATEGORIES_MAX) return;
        categories.push(labelOf(row, at));
        values.forEach((v, i) => ys[i]?.push(v));
      });
      return {
        axis,
        categories,
        series: ys.map((y) => ({ xs: [], ys: y })),
        other: null,
        rows,
        skipped,
        sampling: kept > CHART_CATEGORIES_MAX ? { kind: 'firstRows', rows: CHART_CATEGORIES_MAX } : null,
      };
    }
    const groups = new Map<string | null, Tally[]>();
    const rest = tally(spec.series.length);
    let restRows = 0;
    await read((row, at) => {
      const label = labelOf(row, at);
      const known = groups.get(label);
      const folded = known === undefined && groups.size >= CHART_CATEGORIES_MAX;
      const tallies = known ?? (folded ? rest : tally(spec.series.length));
      if (!add(tallies, cellsOf(row), aggregates)) return void (skipped += 1);
      if (folded) restRows += 1;
      else if (known === undefined) groups.set(label, tallies);
    });
    return {
      axis,
      categories: [...groups.keys()],
      series: aggregates.map((aggregate, i) => ({
        xs: [],
        ys: [...groups.values()].map((t) => valueOf(t[i], aggregate)),
      })),
      other:
        restRows === 0
          ? null
          : { rows: restRows, ys: aggregates.map((a, i) => valueOf(rest[i], a)) },
      rows,
      skipped,
      sampling: null,
    };
  }

  const xOf = (row: readonly CellValue[], at: number): number | null =>
    axis === 'row' ? at + 1 : axis === 'time' ? toTime(row[xIndex] ?? null) : toNumber(row[xIndex] ?? null);
  const byX = (a: { x: number }, b: { x: number }): number => a.x - b.x;

  if (!grouped) {
    const step = rows > perSeries ? Math.ceil(rows / perSeries) : 1;
    const points: { x: number; ys: (number | null)[] }[] = [];
    await read((row, at) => {
      const x = xOf(row, at);
      const ys = cellsOf(row).map(toNumber);
      if (x === null || ys.every((y) => y === null)) return void (skipped += 1);
      if (at % step === 0) points.push({ x, ys });
    });
    if (spec.type !== 'scatter') points.sort(byX);
    return {
      axis,
      categories: [],
      series: spec.series.map((_, i) => ({ xs: points.map((p) => p.x), ys: points.map((p) => p.ys[i] ?? null) })),
      other: null,
      rows,
      skipped,
      sampling: step > 1 ? { kind: 'every', step } : null,
    };
  }

  const groups = new Map<number, Tally[]>();
  await read((row, at) => {
    const x = xOf(row, at);
    if (x === null) return void (skipped += 1);
    const tallies = groups.get(x) ?? tally(spec.series.length);
    if (!add(tallies, cellsOf(row), aggregates)) return void (skipped += 1);
    groups.set(x, tallies);
  });
  const sorted = [...groups.entries()].map(([x, tallies]) => ({ x, tallies })).sort(byX);
  const step = sorted.length > perSeries ? Math.ceil(sorted.length / perSeries) : 1;
  const kept = sorted.filter((_, i) => i % step === 0);
  return {
    axis,
    categories: [],
    series: aggregates.map((aggregate, i) => ({
      xs: kept.map((g) => g.x),
      ys: kept.map((g) => valueOf(g.tallies[i], aggregate)),
    })),
    other: null,
    rows,
    skipped,
    sampling: step > 1 ? { kind: 'every', step } : null,
  };
}
