import {
  suiteError,
  type CellKind,
  type ChartAxis,
  type ChartSpec,
  type ColumnMeta,
  type SuiteErrorException,
} from '@suite/contracts';

// Which charts a result can draw, and how (WP 5.15 plan §2.2–§2.3). The core and the mock refuse what chartProblem
// names; the app checks a saved chart against a new result with it before asking for the data.

/** What a column can be on a chart: a time or a number axis, a category, or nothing. */
export type ColumnRole = 'time' | 'number' | 'category' | 'none';

const ROLES: Record<CellKind, ColumnRole> = {
  number: 'number',
  bigint: 'number',
  decimal: 'number',
  date: 'time',
  timestamp: 'time',
  text: 'category',
  enum: 'category',
  uuid: 'category',
  boolean: 'category',
  time: 'category',
  interval: 'category',
  json: 'none',
  binary: 'none',
  array: 'none',
  other: 'none',
};

export function roleOf(column: Pick<ColumnMeta, 'kind'>): ColumnRole {
  return ROLES[column.kind];
}

/**
 * The axis x is read on. Bar and pie always put x in categories (a number or a date as its text); line, area and
 * scatter place a number or a time along an axis and a category at its band. Without x, line, area and scatter use
 * the row number, and a bar is drawn per row.
 */
export function axisOf(type: ChartSpec['type'], x: Pick<ColumnMeta, 'kind'> | null): ChartAxis {
  if (type === 'bar' || type === 'pie') return 'category';
  if (x === null) return 'row';
  const role = roleOf(x);
  return role === 'number' || role === 'time' ? role : 'category';
}

export type ChartProblemReason =
  | 'incomplete'
  | 'noSeries'
  | 'unknownColumn'
  | 'notChartable'
  | 'mixedAggregates'
  | 'pieShape'
  | 'notNumeric';

export interface ChartProblem {
  reason: ChartProblemReason;
  /** The column the problem is about, where there is one. */
  column?: string;
}

/**
 * Why `columns` can't draw `spec`, or null when they can. A name repeated in the result means its first column, as
 * the grid shows it first. Completeness is the caller's to check.
 */
export function chartProblem(columns: readonly ColumnMeta[], spec: ChartSpec): ChartProblem | null {
  if (spec.series.length === 0) return { reason: 'noSeries' };
  const find = (name: string): ColumnMeta | undefined => columns.find((c) => c.name === name);
  const x = spec.x === null ? null : find(spec.x);
  if (x === undefined) return { reason: 'unknownColumn', column: spec.x ?? '' };
  const missing = spec.series.find((s) => find(s.column) === undefined);
  if (missing) return { reason: 'unknownColumn', column: missing.column };
  if (x !== null && roleOf(x) === 'none') return { reason: 'notChartable', column: x.name };
  const grouped = spec.series.map((s) => s.aggregate !== 'none');
  if (grouped.some((g) => g !== grouped[0])) return { reason: 'mixedAggregates' };
  if (spec.type === 'pie' && (x === null || spec.series.length !== 1)) return { reason: 'pieShape' };
  const notNumber = spec.series.find((s) => s.aggregate !== 'count' && roleOf(find(s.column) ?? { kind: 'other' }) !== 'number');
  if (notNumber) return { reason: 'notNumeric', column: notNumber.column };
  return null;
}

const MESSAGES: Record<ChartProblemReason, (column: string) => string> = {
  incomplete: () => 'The result is still loading.',
  noSeries: () => 'The chart has no series.',
  unknownColumn: (column) => `The result has no column ${column}.`,
  notChartable: (column) => `Column ${column} can't be a chart's x axis.`,
  mixedAggregates: () => 'A chart aggregates every series or none of them.',
  pieShape: () => 'A pie chart needs an x column and one series.',
  notNumeric: (column) => `Column ${column} isn't a number: count it instead.`,
};

/**
 * The INVALID_INPUT `chart.data` answers for `problem`, the same from the core and the mock. `incomplete` (the result
 * is still loading) is the callers' own check; chartProblem never answers it.
 */
export function chartProblemError(problem: ChartProblem): SuiteErrorException {
  return suiteError('INVALID_INPUT', MESSAGES[problem.reason](problem.column ?? ''), {
    ...(problem.reason === 'incomplete' ? { hint: 'Chart it once every row has arrived.' } : {}),
    data: { ...problem },
  });
}
