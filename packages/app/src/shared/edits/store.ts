import type { CellKind, CellValue, EditValue, RowChange } from '@suite/contracts';
import type { GridEditState } from '@suite/grid';
import { shallowRef, type ShallowRef } from 'vue';

import { parseCellText, type PasteError } from './paste';
import { toRowChanges } from './to-row-changes';
import { createHistory } from './undo';
import { validateStaged, type EditWarning } from './validate';

// The staged-edit store (WP 2.2 item 6): changes to a grid's rows are staged here, shown through GridEditState and
// turned into RowChange[] for review. It knows nothing about tables or tabs: the owner gives it the columns and a
// way to read the original rows, so query results (WP 3.1) can reuse it. Every change makes a new immutable
// snapshot, which is what undo and redo walk.

export interface EditColumn {
  /** The grid column key (the name, or name#index for a repeated name). */
  key: string;
  /** The database column name, used in RowChange. */
  name: string;
  kind: CellKind;
  typeName?: string;
  nullable: boolean | null;
  /** Default true. */
  editable?: boolean;
  /** The column has a default value, so an insert may leave it out. */
  hasDefault?: boolean;
  /** Filled in by the database on insert (serial, identity, auto_increment). */
  autoIncrement?: boolean;
  enumValues?: string[] | null;
}

export interface EditStoreOptions {
  columns(): readonly EditColumn[];
  /** Rows in the source; inserted rows are numbered from here. */
  rowCount(): number;
  /** The source row, in column order; read when a row is first changed, to keep its original key. */
  row(index: number): readonly CellValue[] | undefined;
  /** Undo steps kept; default 200. */
  historyLimit?: number;
}

export interface CellRef {
  row: number;
  column: string;
}

export interface InsertedRow {
  /** Temporary id, `new-<n>`. */
  id: string;
  values: ReadonlyMap<string, EditValue>;
}

/** One immutable snapshot of everything staged. */
export interface Staged {
  /** Source row → column key → staged value. */
  updates: ReadonlyMap<number, ReadonlyMap<string, EditValue>>;
  /** Source rows as they were when first changed. */
  originals: ReadonlyMap<number, readonly CellValue[]>;
  inserted: readonly InsertedRow[];
  deleted: ReadonlySet<number>;
}

export interface PasteResult {
  errors: PasteError[];
  /** Row indexes of the rows the paste inserted. */
  inserted: number[];
}

export interface EditStore {
  /** For the grid's `editState`; a new object after every change. */
  readonly state: ShallowRef<GridEditState>;
  /** How many RowChanges a commit would send. */
  readonly pending: ShallowRef<number>;
  readonly canUndo: ShallowRef<boolean>;
  readonly canRedo: ShallowRef<boolean>;
  /** The owner's columns, as given. */
  columns(): readonly EditColumn[];
  /** Rows in the source, as the owner gives them; inserted rows are numbered from here. */
  rowCount(): number;
  edit(row: number, column: string, value: EditValue): void;
  /** Several cells as one undo step. */
  editMany(cells: (CellRef & { value: EditValue })[]): void;
  setNull(cells: CellRef[]): void;
  setDefault(cells: CellRef[]): void;
  /** Appends a row; returns its index (rowCount + position). */
  insert(values?: Record<string, EditValue>): number;
  /** Copies rows (with their staged values, without auto-increment columns) as inserts; returns their indexes. */
  duplicate(rows: number[]): number[];
  /** Marks source rows deleted; removes inserted rows. */
  deleteRows(rows: number[]): void;
  /** Pastes from `anchor` across `columnOrder` (the visible columns in display order); extra rows are inserted. */
  paste(anchor: CellRef, matrix: string[][], columnOrder: readonly string[]): PasteResult;
  undo(): boolean;
  redo(): boolean;
  /** Drops every staged change and the history. */
  discard(): void;
  hasChanges(): boolean;
  snapshot(): Staged;
  /** The staged value of one cell, if any. */
  staged(row: number, column: string): EditValue | undefined;
  /** A row with its staged values applied (unset cells of inserted rows are NULL; DEFAULT shows as NULL). */
  rowValues(row: number): readonly CellValue[] | undefined;
  insertedIds(): string[];
  warnings(): EditWarning[];
  toRowChanges(keyColumns: readonly string[]): RowChange[];
}

const EMPTY: Staged = { updates: new Map(), originals: new Map(), inserted: [], deleted: new Set() };

/** What the grid shows for a staged DEFAULT. */
export const DEFAULT_DISPLAY: CellValue = { $t: 'other', v: 'DEFAULT', typeName: 'default' };

export const isDefault = (value: EditValue | undefined): value is { $default: true } =>
  typeof value === 'object' && value !== null && '$default' in value;

const same = (a: EditValue | undefined, b: EditValue | undefined): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

export function createEditStore(options: EditStoreOptions): EditStore {
  let current: Staged = EMPTY;
  let nextId = 1;
  const history = createHistory<Staged>(options.historyLimit ?? 200);

  const state = shallowRef<GridEditState>(viewOf(EMPTY));
  const pending = shallowRef(0);
  const canUndo = shallowRef(false);
  const canRedo = shallowRef(false);

  const columnsByKey = (): Map<string, { column: EditColumn; index: number }> =>
    new Map(options.columns().map((column, index) => [column.key, { column, index }]));

  function viewOf(staged: Staged): GridEditState {
    const base = options.rowCount();
    const dirty = new Map<number, ReadonlySet<string>>();
    for (const [row, cells] of staged.updates) if (cells.size > 0) dirty.set(row, new Set(cells.keys()));
    return {
      dirty,
      inserted: staged.inserted.map((_, i) => base + i),
      deleted: staged.deleted,
      valueAt(row, key) {
        const value =
          row >= base ? staged.inserted[row - base]?.values.get(key) : staged.updates.get(row)?.get(key);
        if (value === undefined) return undefined;
        return isDefault(value) ? DEFAULT_DISPLAY : value;
      },
    };
  }

  function publish(): void {
    state.value = viewOf(current);
    pending.value = countChanges(current);
    canUndo.value = history.canUndo();
    canRedo.value = history.canRedo();
  }

  function commit(next: Staged): void {
    if (next === current) return;
    history.push(current);
    current = next;
    publish();
  }

  /** Applies cell values to a copy of the snapshot; unchanged when nothing applied. */
  function withCells(from: Staged, cells: (CellRef & { value: EditValue })[]): Staged {
    const columns = columnsByKey();
    const base = options.rowCount();
    let updates: Map<number, ReadonlyMap<string, EditValue>> | null = null;
    let originals: Map<number, readonly CellValue[]> | null = null;
    let inserted: InsertedRow[] | null = null;
    for (const { row, column, value } of cells) {
      const found = columns.get(column);
      if (!found || found.column.editable === false) continue;
      if (row >= base) {
        const at = row - base;
        const list: readonly InsertedRow[] = inserted ?? from.inserted;
        const target = list[at];
        if (!target || same(target.values.get(column), value)) continue;
        inserted ??= [...from.inserted];
        inserted[at] = { id: target.id, values: new Map(target.values).set(column, value) };
        continue;
      }
      if (from.deleted.has(row)) continue;
      const original = (originals ?? from.originals).get(row) ?? options.row(row);
      if (!original) throw new Error(`Row ${row} is not loaded`);
      const before = (updates ?? from.updates).get(row);
      const restores = same(original[found.index] ?? null, value);
      if (restores ? !before?.has(column) : same(before?.get(column), value)) continue;
      const cellsNow = new Map(before ?? []);
      if (restores) cellsNow.delete(column);
      else cellsNow.set(column, value);
      updates ??= new Map(from.updates);
      originals ??= new Map(from.originals);
      if (cellsNow.size === 0) updates.delete(row);
      else updates.set(row, cellsNow);
      if (!originals.has(row)) originals.set(row, original);
    }
    if (!updates && !inserted) return from;
    return {
      ...from,
      updates: updates ?? from.updates,
      originals: originals ?? from.originals,
      inserted: inserted ?? from.inserted,
    };
  }

  function insertRows(from: Staged, rows: Map<string, EditValue>[]): Staged {
    return {
      ...from,
      inserted: [...from.inserted, ...rows.map((values) => ({ id: `new-${nextId++}`, values }))],
    };
  }

  function valuesOf(row: number): Map<string, EditValue> | undefined {
    const base = options.rowCount();
    const columns = options.columns();
    if (row >= base) {
      const target = current.inserted[row - base];
      return target ? new Map(target.values) : undefined;
    }
    const source = current.originals.get(row) ?? options.row(row);
    if (!source) return undefined;
    const staged = current.updates.get(row);
    // `has`, not `??`: a staged NULL is a value.
    return new Map(
      columns.map((c, i) => [c.key, staged?.has(c.key) ? (staged.get(c.key) ?? null) : (source[i] ?? null)]),
    );
  }

  const store: EditStore = {
    state,
    pending,
    canUndo,
    canRedo,
    columns: () => options.columns(),
    rowCount: () => options.rowCount(),
    edit(row, column, value) {
      commit(withCells(current, [{ row, column, value }]));
    },
    editMany(cells) {
      commit(withCells(current, cells));
    },
    setNull(cells) {
      commit(
        withCells(
          current,
          cells.map((c) => ({ ...c, value: null })),
        ),
      );
    },
    setDefault(cells) {
      commit(
        withCells(
          current,
          cells.map((c) => ({ ...c, value: { $default: true } })),
        ),
      );
    },
    insert(values = {}) {
      const at = options.rowCount() + current.inserted.length;
      commit(insertRows(current, [new Map(Object.entries(values))]));
      return at;
    },
    duplicate(rows) {
      const skip = new Set(
        options
          .columns()
          .filter((c) => c.autoIncrement || c.editable === false)
          .map((c) => c.key),
      );
      const copies: Map<string, EditValue>[] = [];
      for (const row of [...rows].sort((a, b) => a - b)) {
        const values = valuesOf(row);
        if (!values) continue;
        for (const key of skip) values.delete(key);
        copies.push(values);
      }
      if (copies.length === 0) return [];
      const first = options.rowCount() + current.inserted.length;
      commit(insertRows(current, copies));
      return copies.map((_, i) => first + i);
    },
    deleteRows(rows) {
      const base = options.rowCount();
      const drop = new Set(rows.filter((r) => r >= base).map((r) => r - base));
      const deleted = new Set(current.deleted);
      const originals = new Map(current.originals);
      for (const row of rows) {
        if (row >= base || deleted.has(row)) continue;
        const original = originals.get(row) ?? options.row(row);
        if (!original) throw new Error(`Row ${row} is not loaded`);
        originals.set(row, original);
        deleted.add(row);
      }
      if (drop.size === 0 && deleted.size === current.deleted.size) return;
      commit({
        ...current,
        deleted,
        originals,
        inserted: current.inserted.filter((_, i) => !drop.has(i)),
      });
    },
    paste(anchor, matrix, columnOrder) {
      const columns = columnsByKey();
      const start = columnOrder.indexOf(anchor.column);
      const errors: PasteError[] = [];
      if (start < 0) return { errors, inserted: [] };
      const base = options.rowCount();
      const total = base + current.inserted.length;
      const cells: (CellRef & { value: EditValue })[] = [];
      const extra: Map<string, EditValue>[] = [];
      matrix.forEach((line, r) => {
        const row = anchor.row + r;
        const target = row < total ? null : new Map<string, EditValue>();
        line.forEach((text, c) => {
          const key = columnOrder[start + c];
          const column = key === undefined ? undefined : columns.get(key)?.column;
          if (!column || column.editable === false) return;
          const parsed = parseCellText(text, column);
          if ('error' in parsed) {
            errors.push({ row, column: column.key, message: parsed.error });
            return;
          }
          if (target) target.set(column.key, parsed.value);
          else cells.push({ row, column: column.key, value: parsed.value });
        });
        if (target) extra.push(target);
      });
      let next = withCells(current, cells);
      if (extra.length > 0) next = insertRows(next, extra);
      const first = base + next.inserted.length - extra.length;
      commit(next);
      return { errors, inserted: extra.map((_, i) => first + i) };
    },
    undo() {
      const previous = history.undo(current);
      if (previous === undefined) return false;
      current = previous;
      publish();
      return true;
    },
    redo() {
      const next = history.redo(current);
      if (next === undefined) return false;
      current = next;
      publish();
      return true;
    },
    discard() {
      current = EMPTY;
      history.clear();
      publish();
    },
    hasChanges: () => countChanges(current) > 0,
    snapshot: () => current,
    staged(row, column) {
      const base = options.rowCount();
      return row >= base
        ? current.inserted[row - base]?.values.get(column)
        : current.updates.get(row)?.get(column);
    },
    rowValues(row) {
      const values = valuesOf(row);
      if (!values) return undefined;
      return options.columns().map((c) => {
        const value = values.get(c.key);
        return value === undefined || isDefault(value) ? null : value;
      });
    },
    insertedIds: () => current.inserted.map((r) => r.id),
    warnings: () => validateStaged(current, options.columns(), options.rowCount()),
    toRowChanges: (keyColumns) => toRowChanges(current, options.columns(), keyColumns),
  };
  return store;
}

function countChanges(staged: Staged): number {
  let count = staged.inserted.length + staged.deleted.size;
  for (const [row, cells] of staged.updates) if (cells.size > 0 && !staged.deleted.has(row)) count++;
  return count;
}
