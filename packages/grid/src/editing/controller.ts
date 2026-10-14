import type { CellValue, EditValue, RowRange } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import type { CellPos } from '../selection/model';
import type { GridColumn } from '../types';
import type { EditMove } from './editor';
import { editorKind, isEditableValue, type EditorKind } from './validate';

// The edit controller (WP 1.9 item 6): which cell is being edited, whether a cell may be edited at all, and what
// a commit or a bulk action emits. The grid never applies an edit itself: it emits `edit` or `set-null`, the
// owner stages the change and passes `editState` back. `readOnly` and a column's `editable: false` are checked
// here, so no path (keys, typing, paste, the menu) can get around them.

export interface EditTarget extends CellPos {
  column: GridColumn;
  kind: EditorKind;
  /** The value the editor starts from (staged or source). */
  value: CellValue | undefined;
  /** A printable key that started the edit. */
  initialText?: string;
}

export interface EditControllerOptions {
  readOnly(): boolean;
  /** The column at a display position. */
  column(col: number): GridColumn | undefined;
  /** The value a cell shows: staged, else the source's; undefined while the row isn't loaded. */
  value(row: number, column: GridColumn): CellValue | undefined;
  deleted(row: number): boolean;
  emitEdit(row: number, column: string, value: EditValue): void;
  emitSetNull(cells: { row: number; column: string }[]): void;
  /** After a commit or cancel: the grid takes focus back and moves for Tab. */
  finished(move: EditMove): void;
}

/** Bulk actions (Set NULL, Set DEFAULT, clearing cells) act on at most this many cells. */
export const MAX_BULK_CELLS = 10_000;

export interface EditController {
  editing: Readonly<ShallowRef<EditTarget | null>>;
  canEdit(pos: CellPos): boolean;
  start(pos: CellPos, initialText?: string): boolean;
  commit(value: EditValue, move: EditMove): void;
  cancel(): void;
  /** Ends the edit without emitting (an editor slot staged the cells itself); no-op when nothing is edited. */
  finish(move: EditMove): void;
  /** The cells among `cells` that Set NULL applies to: editable and nullable. */
  nullable(cells: Iterable<CellPos>): CellPos[];
  /** The cells among `cells` that can be edited. */
  editable(cells: Iterable<CellPos>): CellPos[];
  setNull(cells: Iterable<CellPos>): boolean;
  setDefault(cells: Iterable<CellPos>): boolean;
  /**
   * Delete/Backspace on cells (03 §7.2): NULL in nullable columns (one set-null), '' in non-nullable text
   * columns (one edit each); other cells can't be cleared and are left alone.
   */
  clear(cells: Iterable<CellPos>): boolean;
  /** Whether a paste may start at `pos`: not read-only, and its column editable. */
  canPaste(pos: CellPos): boolean;
}

/** Whether a committed value would change what the cell shows. */
function sameValue(value: EditValue, current: CellValue | undefined): boolean {
  return current !== undefined && JSON.stringify(value) === JSON.stringify(current);
}

export function createEditController(options: EditControllerOptions): EditController {
  const editing = shallowRef<EditTarget | null>(null);

  function target(pos: CellPos): EditTarget | null {
    if (options.readOnly() || options.deleted(pos.row)) return null;
    const column = options.column(pos.col);
    if (!column || column.editable === false) return null;
    const value = options.value(pos.row, column);
    if (value === undefined || !isEditableValue(value)) return null;
    const kind = editorKind(column, value);
    return kind ? { ...pos, column, kind, value } : null;
  }

  const editable = (cells: Iterable<CellPos>): CellPos[] => {
    const out: CellPos[] = [];
    for (const pos of cells) if (target(pos)) out.push(pos);
    return out;
  };

  const nullable = (cells: Iterable<CellPos>): CellPos[] =>
    editable(cells).filter((pos) => options.column(pos.col)?.nullable !== false);
  const ref = (pos: CellPos) => ({ row: pos.row, column: options.column(pos.col)?.key ?? '' });

  const controller: EditController = {
    editing,
    canEdit: (pos) => target(pos) !== null,
    start(pos, initialText) {
      const next = target(pos);
      if (!next) return false;
      editing.value = initialText === undefined ? next : { ...next, initialText };
      return true;
    },
    commit(value, move) {
      const current = editing.value;
      if (!current) return;
      editing.value = null;
      if (!sameValue(value, current.value)) options.emitEdit(current.row, current.column.key, value);
      options.finished(move);
    },
    cancel() {
      controller.finish('none');
    },
    finish(move) {
      if (!editing.value) return;
      editing.value = null;
      options.finished(move);
    },
    editable,
    nullable,
    setNull(cells) {
      const targets = nullable(cells);
      if (!targets.length) return false;
      options.emitSetNull(targets.map(ref));
      return true;
    },
    setDefault(cells) {
      const targets = editable(cells);
      for (const pos of targets) {
        const { row, column } = ref(pos);
        options.emitEdit(row, column, { $default: true });
      }
      return targets.length > 0;
    },
    clear(cells) {
      const targets = editable(cells);
      const toNull: CellPos[] = [];
      const toEmpty: CellPos[] = [];
      for (const pos of targets) {
        const column = options.column(pos.col);
        if (column?.nullable !== false) toNull.push(pos);
        else if (column.kind === 'text') toEmpty.push(pos);
      }
      if (toNull.length) options.emitSetNull(toNull.map(ref));
      for (const pos of toEmpty) {
        const { row, column } = ref(pos);
        options.emitEdit(row, column, '');
      }
      return toNull.length + toEmpty.length > 0;
    },
    canPaste(pos) {
      return !options.readOnly() && options.column(pos.col)?.editable !== false && !options.deleted(pos.row);
    },
  };
  return controller;
}

/**
 * The selected cells in row, then column order, each once; null when the ranges hold more than `limit` cells, so
 * a select-all over a million rows never builds a million-entry list.
 */
export function selectedCells(ranges: readonly RowRange[], limit = MAX_BULK_CELLS): CellPos[] | null {
  let area = 0;
  for (const range of ranges) area += (range.rowEnd - range.rowStart) * (range.colEnd - range.colStart);
  if (area > limit) return null;
  const seen = new Set<string>();
  const cells: CellPos[] = [];
  for (const range of ranges)
    for (let row = range.rowStart; row < range.rowEnd; row++)
      for (let col = range.colStart; col < range.colEnd; col++) {
        const id = `${row}:${col}`;
        if (seen.has(id)) continue;
        seen.add(id);
        cells.push({ row, col });
      }
  return cells.sort((a, b) => a.row - b.row || a.col - b.col);
}
