import type { CellValue } from '@suite/contracts';

import type { GridEditState } from '../types';

// The edit-state overlay (WP 1.9 item 6, 03 §9): how a row and a cell render given the owner's GridEditState.
// Pure. Inserted rows are the rows after rowCount; a staged value shows where `dirty` marks the cell, or anywhere
// in an inserted row. valueAt is asked only for those cells, so a clean row costs a Map lookup and nothing more.

export interface RowOverlay {
  inserted: boolean;
  deleted: boolean;
  /** The row's changed column keys, or null when none changed. */
  dirty: ReadonlySet<string> | null;
}

/** Every clean row shares this object. */
const CLEAN: RowOverlay = Object.freeze({ inserted: false, deleted: false, dirty: null });

export function rowOverlay(state: GridEditState | undefined, row: number, rowCount: number): RowOverlay {
  if (!state) return CLEAN;
  const inserted = row >= rowCount;
  const deleted = state.deleted.has(row);
  const dirty = state.dirty.get(row);
  if (!inserted && !deleted && !dirty?.size) return CLEAN;
  return { inserted, deleted, dirty: dirty?.size ? dirty : null };
}

/** Rows the grid shows: the source's, then the owner's inserted rows. */
export function displayRowCount(rowCount: number, state: GridEditState | undefined): number {
  return rowCount + (state?.inserted.length ?? 0);
}

/** The value a cell shows: the staged one (even a staged NULL) where there is one, else `base`. */
export function overlayValue(
  state: GridEditState | undefined,
  overlay: RowOverlay,
  row: number,
  key: string,
  base: CellValue | undefined,
): CellValue | undefined {
  if (!state || (!overlay.inserted && !overlay.dirty?.has(key))) return base;
  const staged = state.valueAt(row, key);
  return staged === undefined ? base : staged;
}
