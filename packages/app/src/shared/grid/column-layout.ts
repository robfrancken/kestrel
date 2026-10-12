import type { CellValue, RowRange } from '@suite/contracts';
import type { GridColumn, RowSource } from '@suite/grid';
import { computed } from 'vue';

// A grid's column layout kept by its owner (DATA-5): order, widths, hidden and pinned columns. The grid resets its
// own header state whenever its columns change, so an owner that rebuilds its source (a new page, a sorted or
// filtered result) applies the layout to the new columns. The grid has no prop for a column order, and a column's
// position in `source.columns` is its position in every row, so the grid gets a view of the source whose columns,
// and rows, are in the user's order; `map` turns a view position back into the source's. Used by the table browser
// (persisted per table) and query results (kept while the result is open).

export interface ColumnLayout {
  order: string[];
  widths: Record<string, number>;
  hidden: string[];
  pinned: string[];
}

export const emptyLayout = (): ColumnLayout => ({ order: [], widths: {}, hidden: [], pinned: [] });

export interface ColumnView {
  columns: GridColumn[];
  /** View position → result position. */
  map: number[];
}

export function applyLayout(columns: readonly GridColumn[], layout: ColumnLayout): ColumnView {
  const rank = new Map(layout.order.map((key, i) => [key, i]));
  const indexed = columns.map((column, index) => ({ column, index }));
  // Columns the saved order doesn't know (new ones) keep their place after the known ones.
  indexed.sort(
    (a, b) =>
      (rank.get(a.column.key) ?? layout.order.length + a.index) -
      (rank.get(b.column.key) ?? layout.order.length + b.index),
  );
  const hidden = new Set(layout.hidden);
  const pinned = new Set(layout.pinned);
  return {
    columns: indexed.map(({ column }) => {
      const width = layout.widths[column.key];
      return {
        ...column,
        ...(width === undefined ? {} : { width }),
        hidden: hidden.has(column.key),
        pinned: pinned.has(column.key),
      };
    }),
    map: indexed.map(({ index }) => index),
  };
}

/** A RowSource over `base` with the view's columns, rows permuted to match (cached per row). */
export function createViewSource(base: RowSource, view: () => ColumnView): RowSource {
  const columns = computed(() => view().columns);
  let lastMap: number[] | null = null;
  let identity = true;
  let cache = new WeakMap<readonly CellValue[], readonly CellValue[]>();
  return {
    columns,
    rowCount: base.rowCount,
    complete: base.complete,
    version: base.version,
    ensureRange: (start, end) => base.ensureRange(start, end),
    getRow(index) {
      const row = base.getRow(index);
      if (!row) return row;
      const { map } = view();
      if (map !== lastMap) {
        lastMap = map;
        identity = map.every((from, to) => from === to);
        cache = new WeakMap();
      }
      if (identity) return row;
      let permuted = cache.get(row);
      if (!permuted) {
        permuted = map.map((from) => row[from] ?? null);
        cache.set(row, permuted);
      }
      return permuted;
    },
  };
}

/**
 * The grid reports ranges in its view's column positions; results.copy wants the source's. A range over reordered
 * columns becomes one range per run of consecutive source columns, in view order.
 */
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
