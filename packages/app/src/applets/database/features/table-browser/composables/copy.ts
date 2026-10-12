import type { RowRange } from '@suite/contracts';

// Copy (WP 2.2 item 10, DATA-9): the grid reports ranges in its source's column positions, which here are the
// user's column order; results.copy wants the result's. A range over reordered columns becomes one range per run of
// consecutive result columns, in view order.

export function mapRanges(ranges: readonly RowRange[], map: readonly number[]): RowRange[] {
  const out: RowRange[] = [];
  for (const range of ranges) {
    let start: number | null = null;
    let previous = -2;
    for (let view = range.colStart; view < range.colEnd; view++) {
      const column = map[view] ?? view;
      if (start !== null && column === previous + 1) {
        previous = column;
        continue;
      }
      if (start !== null) out.push({ ...range, colStart: start, colEnd: previous + 1 });
      start = column;
      previous = column;
    }
    if (start !== null) out.push({ ...range, colStart: start, colEnd: previous + 1 });
  }
  return out;
}
