import { describe, expect, it } from 'vitest';

import { layoutColumns } from '../columns';
import {
  clampSelection,
  clickCell,
  collapseSelection,
  dragTo,
  EMPTY_SELECTION,
  isCellSelected,
  move,
  selectAll,
  selectColumns,
  selectedRanges,
  selectRows,
  type SelectionBounds,
  type SelectionState,
} from '../selection/model';
import { makeColumns } from './helpers';

// WP 1.9 item 4 and acceptance criterion 4: the selection model. Rows and columns are display positions (the
// visible columns in on-screen order, pinned first); ranges are normalized and exclusive at the end.

const bounds: SelectionBounds = { rowCount: 100, colCount: 5, pageRows: 10 };
const none = { shift: false, mod: false };
const shift = { shift: true, mod: false };
const mod = { shift: false, mod: true };

const at = (row: number, col: number): SelectionState => clickCell(EMPTY_SELECTION, { row, col }, none);
const range = (rowStart: number, rowEnd: number, colStart: number, colEnd: number) => ({
  rowStart,
  rowEnd,
  colStart,
  colEnd,
});

describe('clicks and drags', () => {
  it('a click sets the active cell and a one-cell range', () => {
    const state = at(3, 2);
    expect(state.active).toEqual({ row: 3, col: 2 });
    expect(state.ranges).toEqual([range(3, 4, 2, 3)]);
  });

  it('Shift+click extends from the anchor, normalized, and keeps the active cell', () => {
    const state = clickCell(at(5, 3), { row: 2, col: 1 }, shift);
    expect(state.active).toEqual({ row: 5, col: 3 });
    expect(state.ranges).toEqual([range(2, 6, 1, 4)]);
  });

  it('Shift+click with no selection acts as a plain click', () => {
    expect(clickCell(EMPTY_SELECTION, { row: 1, col: 1 }, shift).ranges).toEqual([range(1, 2, 1, 2)]);
  });

  it('a drag extends the last range like Shift+click', () => {
    let state = at(1, 1);
    state = dragTo(state, { row: 4, col: 3 });
    state = dragTo(state, { row: 0, col: 0 });
    expect(state.ranges).toEqual([range(0, 2, 0, 2)]);
    expect(state.active).toEqual({ row: 1, col: 1 });
  });

  it('Mod+click adds a range and moves the active cell; Shift+click then extends only the new range', () => {
    let state = clickCell(at(0, 0), { row: 5, col: 2 }, mod);
    expect(state.ranges).toEqual([range(0, 1, 0, 1), range(5, 6, 2, 3)]);
    expect(state.active).toEqual({ row: 5, col: 2 });
    state = clickCell(state, { row: 6, col: 3 }, shift);
    expect(state.ranges).toEqual([range(0, 1, 0, 1), range(5, 7, 2, 4)]);
  });
});

describe('rows, columns and all', () => {
  it('a gutter click selects the whole row; Shift extends and Mod adds rows', () => {
    let state = selectRows(EMPTY_SELECTION, 4, none, bounds);
    expect(state.ranges).toEqual([range(4, 5, 0, 5)]);
    expect(state.active).toEqual({ row: 4, col: 0 });
    state = selectRows(state, 2, shift, bounds);
    expect(state.ranges).toEqual([range(2, 5, 0, 5)]);
    state = selectRows(state, 9, mod, bounds);
    expect(state.ranges).toEqual([range(2, 5, 0, 5), range(9, 10, 0, 5)]);
  });

  it('a header selection selects whole columns; Shift extends and Mod adds columns', () => {
    let state = selectColumns(EMPTY_SELECTION, 1, none, bounds);
    expect(state.ranges).toEqual([range(0, 100, 1, 2)]);
    expect(state.active).toEqual({ row: 0, col: 1 });
    state = selectColumns(state, 3, shift, bounds);
    expect(state.ranges).toEqual([range(0, 100, 1, 4)]);
    state = selectColumns(state, 0, mod, bounds);
    expect(state.ranges).toEqual([range(0, 100, 1, 4), range(0, 100, 0, 1)]);
  });

  it('select all covers every row and column and keeps the active cell', () => {
    const state = selectAll(at(7, 2), bounds);
    expect(state.ranges).toEqual([range(0, 100, 0, 5)]);
    expect(state.active).toEqual({ row: 7, col: 2 });
    expect(selectAll(EMPTY_SELECTION, bounds).active).toEqual({ row: 0, col: 0 });
  });

  it('nothing to select in an empty grid', () => {
    const empty = { rowCount: 0, colCount: 5, pageRows: 10 };
    expect(selectAll(EMPTY_SELECTION, empty)).toEqual(EMPTY_SELECTION);
    expect(move(EMPTY_SELECTION, { kind: 'step', rows: 1, cols: 0 }, false, empty)).toEqual(EMPTY_SELECTION);
  });
});

describe('keyboard motions', () => {
  it('arrows step and clamp at every edge', () => {
    const step = (state: SelectionState, rows: number, cols: number) =>
      move(state, { kind: 'step', rows, cols }, false, bounds);
    expect(step(at(0, 0), -1, 0).active).toEqual({ row: 0, col: 0 });
    expect(step(at(0, 0), 0, -1).active).toEqual({ row: 0, col: 0 });
    expect(step(at(99, 4), 1, 0).active).toEqual({ row: 99, col: 4 });
    expect(step(at(99, 4), 0, 1).active).toEqual({ row: 99, col: 4 });
    expect(step(at(5, 2), 1, 0).ranges).toEqual([range(6, 7, 2, 3)]);
  });

  it('with no active cell, the first motion lands on the first cell', () => {
    expect(move(EMPTY_SELECTION, { kind: 'step', rows: 1, cols: 0 }, false, bounds).active).toEqual({
      row: 0,
      col: 0,
    });
  });

  it('Mod+arrows jump to the data edge', () => {
    expect(move(at(50, 2), { kind: 'edge', rows: 1, cols: 0 }, false, bounds).active).toEqual({
      row: 99,
      col: 2,
    });
    expect(move(at(50, 2), { kind: 'edge', rows: -1, cols: 0 }, false, bounds).active).toEqual({
      row: 0,
      col: 2,
    });
    expect(move(at(50, 2), { kind: 'edge', rows: 0, cols: 1 }, false, bounds).active).toEqual({
      row: 50,
      col: 4,
    });
    expect(move(at(50, 2), { kind: 'edge', rows: 0, cols: -1 }, false, bounds).active).toEqual({
      row: 50,
      col: 0,
    });
  });

  it('Home and End go to the row ends; Mod+Home and Mod+End to the grid corners', () => {
    expect(move(at(5, 2), { kind: 'home' }, false, bounds).active).toEqual({ row: 5, col: 0 });
    expect(move(at(5, 2), { kind: 'end' }, false, bounds).active).toEqual({ row: 5, col: 4 });
    expect(move(at(5, 2), { kind: 'first' }, false, bounds).active).toEqual({ row: 0, col: 0 });
    expect(move(at(5, 2), { kind: 'last' }, false, bounds).active).toEqual({ row: 99, col: 4 });
  });

  it('Page Up and Page Down move by a page and clamp', () => {
    expect(move(at(5, 1), { kind: 'page', pages: 1 }, false, bounds).active).toEqual({ row: 15, col: 1 });
    expect(move(at(5, 1), { kind: 'page', pages: -1 }, false, bounds).active).toEqual({ row: 0, col: 1 });
    expect(move(at(95, 1), { kind: 'page', pages: 1 }, false, bounds).active).toEqual({ row: 99, col: 1 });
  });

  it('Tab wraps to the next row and Shift+Tab to the previous one, stopping at the grid ends', () => {
    expect(move(at(3, 4), { kind: 'tab', forward: true }, false, bounds).active).toEqual({ row: 4, col: 0 });
    expect(move(at(3, 0), { kind: 'tab', forward: false }, false, bounds).active).toEqual({
      row: 2,
      col: 4,
    });
    expect(move(at(99, 4), { kind: 'tab', forward: true }, false, bounds).active).toEqual({
      row: 99,
      col: 4,
    });
    expect(move(at(0, 0), { kind: 'tab', forward: false }, false, bounds).active).toEqual({
      row: 0,
      col: 0,
    });
  });

  it('Shift+motions extend from the anchor and move the far corner, not the active cell', () => {
    let state = move(at(5, 2), { kind: 'step', rows: 1, cols: 0 }, true, bounds);
    state = move(state, { kind: 'step', rows: 0, cols: 1 }, true, bounds);
    expect(state.ranges).toEqual([range(5, 7, 2, 4)]);
    expect(state.active).toEqual({ row: 5, col: 2 });
    state = move(state, { kind: 'step', rows: -3, cols: 0 }, true, bounds);
    expect(state.ranges).toEqual([range(3, 6, 2, 4)]);
    state = move(state, { kind: 'edge', rows: 1, cols: 0 }, true, bounds);
    expect(state.ranges).toEqual([range(5, 100, 2, 4)]);
    state = move(state, { kind: 'home' }, true, bounds);
    expect(state.ranges).toEqual([range(5, 100, 0, 3)]);
  });

  it('a plain motion after a multi-range selection collapses it to one cell', () => {
    const state = clickCell(at(0, 0), { row: 5, col: 2 }, mod);
    expect(move(state, { kind: 'step', rows: 1, cols: 0 }, false, bounds).ranges).toEqual([
      range(6, 7, 2, 3),
    ]);
  });

  it('Escape collapses the selection to the active cell', () => {
    const state = clickCell(at(1, 1), { row: 4, col: 4 }, shift);
    expect(collapseSelection(state).ranges).toEqual([range(1, 2, 1, 2)]);
  });
});

describe('queries', () => {
  it('isCellSelected checks every range', () => {
    const state = clickCell(clickCell(at(0, 0), { row: 1, col: 1 }, shift), { row: 5, col: 3 }, mod);
    expect(isCellSelected(state, 1, 1)).toBe(true);
    expect(isCellSelected(state, 2, 1)).toBe(false);
    expect(isCellSelected(state, 5, 3)).toBe(true);
  });

  it('clampSelection clips ranges to fewer rows and drops the ones left empty', () => {
    const all = selectAll(at(0, 0), bounds);
    expect(clampSelection(all, { ...bounds, rowCount: 10 }).ranges).toEqual([range(0, 10, 0, 5)]);
    const two = clickCell(at(1, 1), { row: 50, col: 2 }, mod);
    const clipped = clampSelection(clickCell(two, { row: 1, col: 1 }, mod), { ...bounds, rowCount: 20 });
    expect(clipped.ranges).toEqual([range(1, 2, 1, 2), range(1, 2, 1, 2)]);
  });

  it('clampSelection drops a selection that no longer fits the data', () => {
    const state = at(90, 4);
    expect(clampSelection(state, bounds)).toBe(state);
    expect(clampSelection(state, { ...bounds, rowCount: 50 })).toEqual(EMPTY_SELECTION);
    expect(clampSelection(state, { ...bounds, colCount: 3 })).toEqual(EMPTY_SELECTION);
  });
});

describe('selectedRanges', () => {
  it('maps display columns to source column indexes, skipping hidden columns', () => {
    const columns = makeColumns(5);
    columns[1] = { ...columns[1]!, hidden: true };
    const display = layoutColumns(columns);
    const shown = [...display.pinned, ...display.scrolling];
    expect(shown.map((laid) => laid.key)).toEqual(['c0', 'c2', 'c3', 'c4']);
    // Display columns 0–1 are source columns 0 and 2: two runs.
    const state = clickCell(at(0, 0), { row: 2, col: 1 }, shift);
    expect(selectedRanges(state, shown)).toEqual([range(0, 3, 0, 1), range(0, 3, 2, 3)]);
    // Display columns 1–3 are source columns 2–4: one run.
    expect(selectedRanges(clickCell(at(0, 1), { row: 0, col: 3 }, shift), shown)).toEqual([
      range(0, 1, 2, 5),
    ]);
  });

  it('crosses the pinned/scrolling boundary in display order', () => {
    const columns = makeColumns(4);
    columns[3] = { ...columns[3]!, pinned: true };
    const display = layoutColumns(columns);
    const shown = [...display.pinned, ...display.scrolling];
    expect(shown.map((laid) => laid.index)).toEqual([3, 0, 1, 2]);
    expect(selectedRanges(clickCell(at(4, 0), { row: 4, col: 2 }, shift), shown)).toEqual([
      range(4, 5, 3, 4),
      range(4, 5, 0, 2),
    ]);
  });

  it('is empty without a selection', () => {
    expect(selectedRanges(EMPTY_SELECTION, [])).toEqual([]);
  });
});
