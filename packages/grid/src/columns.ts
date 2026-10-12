import type { GridColumn } from './types';

// Column layout (WP 1.9 items 1 and 3): which columns show, in what order, how wide, and which are pinned.
// The owner persists widths, order, visibility and pins from the grid's events; `ColumnState` is the grid's local
// view of those changes until the owner's columns catch up, so the grid never mutates its props.

export interface ColumnState {
  widths?: Readonly<Record<string, number>>;
  order?: readonly string[] | null;
  hidden?: ReadonlySet<string>;
  pinned?: ReadonlySet<string>;
}

export interface LaidColumn {
  key: string;
  column: GridColumn;
  /** The column's position in the source's columns, which is its position in every row. */
  index: number;
  width: number;
}

export interface ColumnLayout {
  pinned: LaidColumn[];
  scrolling: LaidColumn[];
  pinnedWidth: number;
  scrollingWidth: number;
}

export const DEFAULT_COLUMN_WIDTH = 160;
export const MIN_COLUMN_WIDTH = 40;

export function layoutColumns(
  columns: readonly GridColumn[],
  options: { defaultWidth?: number; state?: ColumnState } = {},
): ColumnLayout {
  const { defaultWidth = DEFAULT_COLUMN_WIDTH, state = {} } = options;
  let ordered = columns;
  if (state.order?.length) {
    const rank = new Map(state.order.map((key, i) => [key, i]));
    // Columns the order doesn't know (new ones) keep their place after the known ones.
    ordered = columns
      .map((column, i) => ({ column, rank: rank.get(column.key) ?? state.order!.length + i }))
      .sort((a, b) => a.rank - b.rank)
      .map((entry) => entry.column);
  }
  const indexes = new Map(columns.map((column, i) => [column, i]));
  const layout: ColumnLayout = { pinned: [], scrolling: [], pinnedWidth: 0, scrollingWidth: 0 };
  for (const column of ordered) {
    const hidden = state.hidden ? state.hidden.has(column.key) : column.hidden;
    if (hidden) continue;
    const width = Math.max(MIN_COLUMN_WIDTH, state.widths?.[column.key] ?? column.width ?? defaultWidth);
    const laid = { key: column.key, column, index: indexes.get(column) ?? -1, width };
    if (state.pinned ? state.pinned.has(column.key) : column.pinned) {
      layout.pinned.push(laid);
      layout.pinnedWidth += width;
    } else {
      layout.scrolling.push(laid);
      layout.scrollingWidth += width;
    }
  }
  return layout;
}
