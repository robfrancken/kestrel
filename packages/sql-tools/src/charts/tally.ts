import { CHART_POINTS_MAX, type CellValue, type ChartSpec } from '@suite/contracts';

import { toNumber } from './values';

// How a chart adds up one group's rows (WP 5.15 plan §2.3): the core and the mock aggregate the same way.

export type ChartAggregate = ChartSpec['series'][number]['aggregate'];

/** One series' running sum and count: for `count`, of non-null cells; otherwise of numbers. */
export interface Tally {
  sum: number;
  count: number;
}

export const newTallies = (series: number): Tally[] => Array.from({ length: series }, () => ({ sum: 0, count: 0 }));

/** Adds one row's series cells to its group's tallies; false when no series had a value, so the row is left out. */
export function addRow(tallies: Tally[], cells: readonly CellValue[], aggregates: readonly ChartAggregate[]): boolean {
  let any = false;
  cells.forEach((cell, i) => {
    const tally = tallies[i];
    if (tally === undefined) return;
    if (aggregates[i] === 'count') {
      if (cell === null) return;
    } else {
      const n = toNumber(cell);
      if (n === null) return;
      tally.sum += n;
    }
    tally.count += 1;
    any = true;
  });
  return any;
}

/** A tally's value: its count, or its sum or average (null with nothing to add up). */
export function tallyValue(tally: Tally | undefined, aggregate: ChartAggregate): number | null {
  if (tally === undefined) return null;
  if (aggregate === 'count') return tally.count;
  if (tally.count === 0) return null;
  return aggregate === 'avg' ? tally.sum / tally.count : tally.sum;
}

/** The points each series may have: CHART_POINTS_MAX shared among them. */
export const pointsPerSeries = (series: number): number => Math.floor(CHART_POINTS_MAX / Math.max(1, series));
