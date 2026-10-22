import type { ChartData } from '@suite/contracts';

import { visibleControls } from '#app/shared/controls';
import { timeText, valueText } from './format';

// The cursor's positions on a number, time or row axis (WP 5.15 plan §2.5): every x any series has, in x order, with
// each series' value there, kept in typed arrays and read one position at a time.

/** Every x any series has, ascending, and each series' values at the k-th (null where it has none). */
export function cursorPositions(series: ChartData['series']): { ats: Float64Array; valuesAt(k: number): (number | null)[] } {
  const [first] = series;
  const shared =
    first !== undefined && series.every((s) => s.xs.length === first.xs.length && s.xs.every((x, k) => x === first.xs[k]));
  if (shared) {
    // Lines and areas come sorted from the core; a scatter is in the result's order.
    const order = Uint32Array.from(first.xs, (_, k) => k);
    if (!first.xs.every((x, k) => k === 0 || x >= (first.xs[k - 1] ?? x)))
      order.sort((a, b) => (first.xs[a] ?? 0) - (first.xs[b] ?? 0));
    return {
      ats: Float64Array.from(order, (k) => first.xs[k] ?? 0),
      valuesAt: (k) => series.map((s) => s.ys[order[k] ?? -1] ?? null),
    };
  }
  const ats = Float64Array.from(new Set(series.flatMap((s) => s.xs))).sort();
  const index = new Map<number, number>();
  ats.forEach((at, k) => index.set(at, k));
  // NaN for none: every value the core sends is finite.
  const values = series.map((s) => {
    const column = new Float64Array(ats.length).fill(Number.NaN);
    s.xs.forEach((x, k) => {
      const v = s.ys[k] ?? null;
      if (v !== null) column[index.get(x) ?? -1] = v;
    });
    return column;
  });
  return {
    ats,
    valuesAt: (k) =>
      values.map((column) => {
        const v = column[k] ?? Number.NaN;
        return Number.isNaN(v) ? null : v;
      }),
  };
}

const DAY = 86_400_000;

/** The labels the chart's text needs: from the locale, with the column names. */
export interface XLabels {
  null: string;
  other: string;
  row(n: number): string;
}

/** A category's label as the chart shows it: control characters as escapes, NULL as the locale writes it. */
export const categoryText = (category: string | null, labels: Pick<XLabels, 'null'>): string =>
  visibleControls(category ?? labels.null);

/** How an x value on a number, time or row axis is written in the tooltip and the table. */
export function xText(data: ChartData, labels: XLabels, locale: string): (at: number) => string {
  const withTime = data.axis === 'time' && data.series.some((s) => s.xs.some((t) => t % DAY !== 0));
  return (at) =>
    data.axis === 'time' ? timeText(at, withTime) : data.axis === 'row' ? labels.row(at) : valueText(at, locale);
}

/** A row of the chart's data: its x as the table writes it, the x itself (null for a category), each series' value. */
export interface TableRow {
  label: string;
  at: number | null;
  values: (number | null)[];
}

/** The chart's points as table rows: each x with every series' value, and Other last when the core folded rows. */
export function tableRows(
  data: ChartData,
  labels: XLabels,
  locale: string,
): { count: number; row(k: number): TableRow } {
  if (data.axis === 'category') {
    const names = data.categories.map((c) => categoryText(c, labels));
    const count = names.length + (data.other ? 1 : 0);
    return {
      count,
      row: (k) =>
        k < names.length
          ? { label: names[k] ?? '', at: null, values: data.series.map((s) => s.ys[k] ?? null) }
          : { label: labels.other, at: null, values: data.series.map((_, i) => data.other?.ys[i] ?? null) },
    };
  }
  const cursor = cursorPositions(data.series);
  const text = xText(data, labels, locale);
  return {
    count: cursor.ats.length,
    row: (k) => {
      const at = cursor.ats[k] ?? 0;
      return { label: text(at), at, values: cursor.valuesAt(k) };
    },
  };
}
