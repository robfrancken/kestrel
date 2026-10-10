import type { RowRange } from '@suite/contracts';

import type { LaidColumn } from '../columns';

// The selection model (WP 1.9 item 4): pure state and operations, no DOM. Rows are row indexes; columns are
// display positions, the visible columns in on-screen order (pinned first, then scrolling), so hidden columns
// are never reachable and every motion moves visually. Ranges are normalized and exclusive at the end, like
// `RowRange`; `selectedRanges` maps them to source column indexes for the owner.

export interface CellPos {
  row: number;
  /** Display position among the visible columns. */
  col: number;
}

export interface SelectionState {
  /** The cell that edits, copies anchor and paste targets. */
  active: CellPos | null;
  /** Where Shift extensions start: the active cell, or the first row or column of a gutter or header pick. */
  anchor: CellPos | null;
  /** The moving corner of the last range while extending. */
  focus: CellPos | null;
  /** Display-space ranges; the last one is the one Shift extends. */
  ranges: readonly RowRange[];
}

export interface SelectionBounds {
  rowCount: number;
  /** Visible columns. */
  colCount: number;
  /** Rows that fit in the viewport: Page Up/Down's step. */
  pageRows: number;
}

export interface Modifiers {
  shift: boolean;
  mod: boolean;
}

export type Motion =
  | { kind: 'step'; rows: number; cols: number }
  /** Mod+arrow: to the first or last row or column. */
  | { kind: 'edge'; rows: number; cols: number }
  | { kind: 'page'; pages: number }
  | { kind: 'home' }
  | { kind: 'end' }
  /** Mod+Home and Mod+End. */
  | { kind: 'first' }
  | { kind: 'last' }
  | { kind: 'tab'; forward: boolean };

export const EMPTY_SELECTION: SelectionState = { active: null, anchor: null, focus: null, ranges: [] };

const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));

function span(a: CellPos, b: CellPos): RowRange {
  return {
    rowStart: Math.min(a.row, b.row),
    rowEnd: Math.max(a.row, b.row) + 1,
    colStart: Math.min(a.col, b.col),
    colEnd: Math.max(a.col, b.col) + 1,
  };
}

/** Replaces the last range (the one being extended), or starts the list. */
const withLast = (ranges: readonly RowRange[], last: RowRange) => [...ranges.slice(0, -1), last];

function single(pos: CellPos): SelectionState {
  return { active: pos, anchor: pos, focus: pos, ranges: [span(pos, pos)] };
}

export function clickCell(state: SelectionState, pos: CellPos, mods: Modifiers): SelectionState {
  if (mods.shift && state.anchor) return dragTo(state, pos);
  if (mods.mod && state.active)
    return { active: pos, anchor: pos, focus: pos, ranges: [...state.ranges, span(pos, pos)] };
  return single(pos);
}

/** Extends the last range from the anchor to `pos` (a drag, or Shift+click). The active cell stays. */
export function dragTo(state: SelectionState, pos: CellPos): SelectionState {
  if (!state.anchor) return single(pos);
  return { ...state, focus: pos, ranges: withLast(state.ranges, span(state.anchor, pos)) };
}

/** A gutter pick: whole rows. Shift extends from the anchor row, Mod adds rows. */
export function selectRows(
  state: SelectionState,
  row: number,
  mods: Modifiers,
  bounds: SelectionBounds,
): SelectionState {
  if (bounds.colCount === 0) return state;
  const lastCol = bounds.colCount - 1;
  if (mods.shift && state.anchor) {
    return {
      ...state,
      focus: { row, col: lastCol },
      ranges: withLast(state.ranges, span({ row: state.anchor.row, col: 0 }, { row, col: lastCol })),
    };
  }
  const active = { row, col: 0 };
  const range = span(active, { row, col: lastCol });
  return {
    active,
    anchor: active,
    focus: { row, col: lastCol },
    ranges: mods.mod && state.active ? [...state.ranges, range] : [range],
  };
}

/** A header pick: whole columns. Shift extends from the anchor column, Mod adds columns. */
export function selectColumns(
  state: SelectionState,
  col: number,
  mods: Modifiers,
  bounds: SelectionBounds,
): SelectionState {
  if (bounds.rowCount === 0) return state;
  const lastRow = bounds.rowCount - 1;
  if (mods.shift && state.anchor) {
    return {
      ...state,
      focus: { row: lastRow, col },
      ranges: withLast(state.ranges, span({ row: 0, col: state.anchor.col }, { row: lastRow, col })),
    };
  }
  const active = { row: 0, col };
  const range = span(active, { row: lastRow, col });
  return {
    active,
    anchor: active,
    focus: { row: lastRow, col },
    ranges: mods.mod && state.active ? [...state.ranges, range] : [range],
  };
}

export function selectAll(state: SelectionState, bounds: SelectionBounds): SelectionState {
  if (bounds.rowCount === 0 || bounds.colCount === 0) return state;
  const first = { row: 0, col: 0 };
  const last = { row: bounds.rowCount - 1, col: bounds.colCount - 1 };
  const active = state.active ?? first;
  return { active, anchor: first, focus: last, ranges: [span(first, last)] };
}

function target(from: CellPos, motion: Motion, bounds: SelectionBounds): CellPos {
  const lastRow = bounds.rowCount - 1;
  const lastCol = bounds.colCount - 1;
  switch (motion.kind) {
    case 'step':
      return { row: clamp(from.row + motion.rows, lastRow), col: clamp(from.col + motion.cols, lastCol) };
    case 'edge':
      return {
        row: motion.rows === 0 ? from.row : motion.rows < 0 ? 0 : lastRow,
        col: motion.cols === 0 ? from.col : motion.cols < 0 ? 0 : lastCol,
      };
    case 'page':
      return { row: clamp(from.row + motion.pages * Math.max(1, bounds.pageRows), lastRow), col: from.col };
    case 'home':
      return { row: from.row, col: 0 };
    case 'end':
      return { row: from.row, col: lastCol };
    case 'first':
      return { row: 0, col: 0 };
    case 'last':
      return { row: lastRow, col: lastCol };
    case 'tab': {
      const flat = from.row * bounds.colCount + from.col + (motion.forward ? 1 : -1);
      const clamped = clamp(flat, bounds.rowCount * bounds.colCount - 1);
      return { row: Math.floor(clamped / bounds.colCount), col: clamped % bounds.colCount };
    }
  }
}

/**
 * A keyboard motion. Plain motions move the active cell and collapse the selection to it; extending motions
 * (Shift) move the far corner of the last range and keep the active cell.
 */
export function move(
  state: SelectionState,
  motion: Motion,
  extend: boolean,
  bounds: SelectionBounds,
): SelectionState {
  if (bounds.rowCount === 0 || bounds.colCount === 0) return state;
  if (!state.active) return single({ row: 0, col: 0 });
  if (extend && state.anchor) return dragTo(state, target(state.focus ?? state.active, motion, bounds));
  return single(target(state.active, motion, bounds));
}

/** Escape: back to the active cell alone. */
export function collapseSelection(state: SelectionState): SelectionState {
  return state.active ? single(state.active) : state;
}

/**
 * Fits a selection to fewer rows or columns (a refresh, deleted rows): ranges are clipped and empty ones
 * dropped, so Delete and Copy never name rows that are gone. A selection whose active cell is gone is dropped.
 */
export function clampSelection(state: SelectionState, bounds: SelectionBounds): SelectionState {
  if (!state.active) return state;
  if (state.active.row >= bounds.rowCount || state.active.col >= bounds.colCount) return EMPTY_SELECTION;
  const fits = (pos: CellPos | null) => !pos || (pos.row < bounds.rowCount && pos.col < bounds.colCount);
  if (
    fits(state.anchor) &&
    fits(state.focus) &&
    state.ranges.every((r) => r.rowEnd <= bounds.rowCount && r.colEnd <= bounds.colCount)
  )
    return state;
  const ranges = state.ranges
    .map((r) => ({
      rowStart: r.rowStart,
      rowEnd: Math.min(r.rowEnd, bounds.rowCount),
      colStart: r.colStart,
      colEnd: Math.min(r.colEnd, bounds.colCount),
    }))
    .filter((r) => r.rowStart < r.rowEnd && r.colStart < r.colEnd);
  const fit = (pos: CellPos | null) =>
    pos && { row: Math.min(pos.row, bounds.rowCount - 1), col: Math.min(pos.col, bounds.colCount - 1) };
  return { active: state.active, anchor: fit(state.anchor), focus: fit(state.focus), ranges };
}

export function isCellSelected(state: SelectionState, row: number, col: number): boolean {
  for (const r of state.ranges) {
    if (row >= r.rowStart && row < r.rowEnd && col >= r.colStart && col < r.colEnd) return true;
  }
  return false;
}

/**
 * The selection for the owner: `RowRange`s over source column indexes (the position in every row). A display
 * range whose columns aren't consecutive in the source (reordered, hidden or pinned columns) splits into one
 * range per consecutive run, in display order.
 */
export function selectedRanges(state: SelectionState, columns: readonly LaidColumn[]): RowRange[] {
  const out: RowRange[] = [];
  for (const r of state.ranges) {
    let runStart = -1;
    let runEnd = -1;
    for (let col = r.colStart; col < r.colEnd; col++) {
      const index = columns[col]?.index;
      if (index === undefined) continue;
      if (index === runEnd) {
        runEnd++;
        continue;
      }
      if (runStart >= 0)
        out.push({ rowStart: r.rowStart, rowEnd: r.rowEnd, colStart: runStart, colEnd: runEnd });
      runStart = index;
      runEnd = index + 1;
    }
    if (runStart >= 0)
      out.push({ rowStart: r.rowStart, rowEnd: r.rowEnd, colStart: runStart, colEnd: runEnd });
  }
  return out;
}

/** Whether a range covers `row` across every column: a row picked from the gutter, or select all. */
export function isRowSelected(state: SelectionState, row: number, colCount: number): boolean {
  return state.ranges.some(
    (r) => r.colStart === 0 && r.colEnd >= colCount && row >= r.rowStart && row < r.rowEnd,
  );
}

/** The rows that whole-row ranges cover, ascending: what Delete removes. */
export function selectedWholeRows(state: SelectionState, colCount: number): number[] {
  const rows = new Set<number>();
  for (const r of state.ranges) {
    if (r.colStart !== 0 || r.colEnd < colCount) continue;
    for (let row = r.rowStart; row < r.rowEnd; row++) rows.add(row);
  }
  return [...rows].sort((a, b) => a - b);
}

const samePos = (a: CellPos | null, b: CellPos | null) =>
  a === b || (!!a && !!b && a.row === b.row && a.col === b.col);

export function sameSelection(a: SelectionState, b: SelectionState): boolean {
  return (
    samePos(a.active, b.active) &&
    a.ranges.length === b.ranges.length &&
    a.ranges.every((r, i) => {
      const o = b.ranges[i]!;
      return (
        r.rowStart === o.rowStart &&
        r.rowEnd === o.rowEnd &&
        r.colStart === o.colStart &&
        r.colEnd === o.colEnd
      );
    })
  );
}
