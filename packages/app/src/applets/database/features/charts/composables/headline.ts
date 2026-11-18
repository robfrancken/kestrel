import type { ChartData, ChartSpec } from '@suite/contracts';

// The chart's headline (UI-27, board NebCharts): the first series' total, when it is a sum or a count, and how the
// last category moved against the one before it. Averages and raw values have no meaningful total, so no headline.

export interface ChartHeadline {
  total: number;
  /** The last category against the one before it: a ratio (0.12 for +12 %) and the last category's label. */
  change: { ratio: number; at: string | null } | null;
}

export function chartHeadline(spec: ChartSpec, data: ChartData): ChartHeadline | null {
  const first = spec.series[0];
  const ys = data.series[0]?.ys;
  if (!first || !ys || (first.aggregate !== 'sum' && first.aggregate !== 'count')) return null;
  const values = ys.filter((y): y is number => y !== null);
  if (values.length === 0) return null;
  const total = values.reduce((sum, y) => sum + y, 0) + (data.other?.ys[0] ?? 0);
  const last = ys.length - 1;
  const [now, before] = [ys[last], ys[last - 1]];
  const change =
    data.axis === 'category' && typeof now === 'number' && typeof before === 'number' && before !== 0
      ? { ratio: (now - before) / Math.abs(before), at: data.categories[last] ?? null }
      : null;
  return { total, change };
}
