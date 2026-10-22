import type { ChartData } from '@suite/contracts';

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
