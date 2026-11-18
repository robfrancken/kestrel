import type { ChartSpec, ColumnMeta } from '@suite/contracts';
import { chartProblem, roleOf, type ChartAggregate } from '@suite/sql-tools';

import { SCATTER_SERIES_MAX, SERIES_SHOWN_MAX } from '../types';

// Whether a chart fits a result, and what the configuration offers (WP 5.15 plan §2.2). The checks are the core's
// (`chartProblem`), so a chart that fits is one the core draws.

export type ChartType = ChartSpec['type'];
export const CHART_TYPES: readonly ChartType[] = ['bar', 'line', 'area', 'scatter', 'pie'];

/** How many series a chart of `type` draws. */
export function seriesLimit(type: ChartType): number {
  return type === 'pie' ? 1 : type === 'scatter' ? SCATTER_SERIES_MAX : SERIES_SHOWN_MAX;
}

/** `spec` as the result can draw it (every series aggregated as the first one is), or null when it can't. */
export function fitSpec(spec: ChartSpec, columns: readonly ColumnMeta[]): ChartSpec | null {
  const aggregate = spec.series[0]?.aggregate ?? 'none';
  const fitted: ChartSpec = { ...spec, series: spec.series.map((s) => ({ ...s, aggregate })) };
  if (fitted.series.length > seriesLimit(fitted.type)) return null;
  return chartProblem(columns, fitted) === null ? fitted : null;
}

/** The chart types `spec` can switch to as it is. */
export function allowedTypes(spec: ChartSpec, columns: readonly ColumnMeta[]): Record<ChartType, boolean> {
  return Object.fromEntries(CHART_TYPES.map((type) => [type, fitSpec({ ...spec, type }, columns) !== null])) as Record<
    ChartType,
    boolean
  >;
}

/** Each column name once, the first of a repeated name (as the core reads it). */
const firsts = (columns: readonly ColumnMeta[]): ColumnMeta[] =>
  columns.filter((c, i) => columns.findIndex((other) => other.name === c.name) === i);

/** The x axis choices: the chartable columns, after the row number (which a pie can't use). */
export function xOptions(type: ChartType, columns: readonly ColumnMeta[]): (string | null)[] {
  const names = firsts(columns)
    .filter((c) => roleOf(c) !== 'none')
    .map((c) => c.name);
  return type === 'pie' ? names : [null, ...names];
}

/** The series choices: numbers, or any column for a count. */
export function seriesOptions(aggregate: ChartAggregate, columns: readonly ColumnMeta[]): string[] {
  return firsts(columns)
    .filter((c) => aggregate === 'count' || roleOf(c) === 'number')
    .map((c) => c.name);
}
