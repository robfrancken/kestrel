import type { RowRange } from '@suite/contracts';
import type { RowSource } from '@suite/grid';

// The rows a grid selection touches (database 1.x §4.1): duplicate, delete and bulk edit act on them, in the table
// browser and in editable query results alike. Rows past the source's end are staged inserts.

/** The table browser's selection limit, and the most rows bulk edit stages at once. */
export const MAX_SELECTED_ROWS = 10_000;

/** Rows the ranges touch (or the active row), sorted, at most `limit`; `total` counts them all without listing. */
export function selectedRows(
  ranges: readonly RowRange[],
  active: { row: number } | null,
  limit: number = MAX_SELECTED_ROWS,
): { rows: number[]; total: number } {
  if (ranges.length === 0) return active ? { rows: [active.row], total: 1 } : { rows: [], total: 0 };
  // Overlapping ranges are merged, so each row is counted once.
  const spans = ranges
    .filter((r) => r.rowEnd > r.rowStart)
    .map((r) => [r.rowStart, r.rowEnd] as const)
    .sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const [start, end] of spans) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  const rows: number[] = [];
  let total = 0;
  for (const [start, end] of merged) {
    total += end - start;
    for (let row = start; row < end && rows.length < limit; row++) rows.push(row);
  }
  return { rows, total };
}

/** Fetches the source rows among `rows` (one ensureRange over their span): the store reads a row's original values
 *  when it first changes. */
export async function fetchRows(
  source: Pick<RowSource, 'rowCount' | 'ensureRange'>,
  rows: readonly number[],
): Promise<void> {
  let first = Infinity;
  let last = -1;
  for (const row of rows)
    if (row < source.rowCount.value) {
      first = Math.min(first, row);
      last = Math.max(last, row);
    }
  if (last >= 0) await source.ensureRange(first, last + 1);
}
