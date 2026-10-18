import type { CellValue, EditValue, TableStructure } from '@suite/contracts';
import type { RowSource } from '@suite/grid';

import type { ActiveRowBulk } from '#app/shell/types';
import { MAX_SELECTED_ROWS } from './selection';
import { isDefault, type EditStore } from './store';

// Bulk edit (database 1.x §4.1, §4.3, DATA-14): the selected rows of an editable grid edited together in row detail.
// Each row gets its own staged change (one `UPDATE … WHERE <key>` per row in review), all of them one undo step.
// Columns that can't take one value on several rows (the primary key, single-column unique keys and indexes) are
// blocked; a column of a composite unique key is not: the database decides at commit.

type BulkValue = { same: true; value: CellValue } | { same: false };

const MIXED: BulkValue = { same: false };

/** The value every row has in `column` (staged values applied), or { same: false }. */
export function bulkValues(store: EditStore, rows: readonly number[], column: string): BulkValue {
  const at = store.columns().findIndex((c) => c.key === column);
  if (at < 0 || rows.length === 0) return MIXED;
  let first: string | null = null;
  let value: CellValue = null;
  for (const row of rows) {
    const values = store.rowValues(row);
    if (!values) return MIXED;
    // A staged DEFAULT reads as NULL in the row, but it isn't NULL.
    const cell = values[at] ?? null;
    const id = isDefault(store.staged(row, column)) ? 'DEFAULT' : JSON.stringify(cell);
    if (first === null) {
      first = id;
      value = cell;
    } else if (id !== first) return MIXED;
  }
  return { same: true, value };
}

/** Stages `values` on every row through editMany: one undo step. */
export function stageOnRows(
  store: EditStore,
  rows: readonly number[],
  values: Record<string, EditValue>,
): void {
  const entries = Object.entries(values);
  store.editMany(rows.flatMap((row) => entries.map(([column, value]) => ({ row, column, value }))));
}

/** The parts of a table's structure the unique check reads. */
type UniqueSource = Pick<TableStructure, 'primaryKey' | 'uniques' | 'indexes'>;

/** Table column names that can't take one value on several rows: the primary key, single-column uniques and
 *  single-column unique indexes (expression indexes excluded). */
export function uniqueColumns(structure: UniqueSource | null): ReadonlySet<string> {
  const names = new Set<string>(structure?.primaryKey ?? []);
  for (const unique of structure?.uniques ?? []) {
    const [only] = unique.columns;
    if (unique.columns.length === 1 && only !== undefined) names.add(only);
  }
  for (const index of structure?.indexes ?? []) {
    const [only] = index.columns;
    if (index.unique && index.columns.length === 1 && only?.name) names.add(only.name);
  }
  return names;
}

/** What every column's value is across `rows`, in one pass over them (each row read once). */
function allValues(store: EditStore, rows: readonly number[]): Map<string, BulkValue> {
  const columns = store.columns();
  const first: (string | undefined)[] = [];
  const values: CellValue[] = [];
  const mixed = new Set<number>();
  for (const row of rows) {
    const cells = store.rowValues(row);
    if (!cells) return new Map();
    columns.forEach((column, i) => {
      if (mixed.has(i)) return;
      const cell = cells[i] ?? null;
      // A staged DEFAULT reads as NULL in the row, but it isn't NULL.
      const id = isDefault(store.staged(row, column.key)) ? 'DEFAULT' : JSON.stringify(cell);
      if (first[i] === undefined) {
        first[i] = id;
        values[i] = cell;
      } else if (first[i] !== id) mixed.add(i);
    });
  }
  return new Map(
    columns.map((column, i): [string, BulkValue] => [
      column.key,
      mixed.has(i) || first[i] === undefined ? MIXED : { same: true, value: values[i] ?? null },
    ]),
  );
}

/** The ActiveRowBulk an owner publishes: rows without deleted ones, counts, valueOf (every column at once, memoised
 *  per store state; all mixed over the limit, where nothing can be edited), blocked (by EditColumn.name), setValues →
 *  stageOnRows. */
export function createActiveRowBulk(input: {
  store: EditStore;
  selected: { rows: number[]; total: number };
  structure: UniqueSource | null;
  /** The owner's key columns (table names): unique by definition, blocked even before the structure is known. */
  keyColumns?: readonly string[];
  /** Checked again when values are set: the owner may have stopped allowing edits (a page loading). */
  canEdit?: () => boolean;
}): ActiveRowBulk {
  const { store, selected } = input;
  const deleted = store.state.value.deleted;
  const rows = selected.rows.filter((row) => !deleted.has(row));
  const unique = new Set([...uniqueColumns(input.structure), ...(input.keyColumns ?? [])]);
  const overLimit = selected.total - selected.rows.length;
  const nameOf = (key: string): string | undefined => store.columns().find((c) => c.key === key)?.name;
  let seen: unknown = null;
  let memo = new Map<string, BulkValue>();

  const bulk: ActiveRowBulk = {
    rows,
    skipped: { deleted: selected.rows.length - rows.length, overLimit },
    valueOf(columnKey) {
      if (overLimit > 0) return MIXED;
      if (store.state.value !== seen) {
        seen = store.state.value;
        memo = allValues(store, rows);
      }
      return memo.get(columnKey) ?? MIXED;
    },
    blocked(columnKey) {
      const name = nameOf(columnKey);
      return name !== undefined && unique.has(name) ? 'unique' : null;
    },
    setValues(values) {
      if (input.canEdit && !input.canEdit()) return;
      // All or nothing: a foreign-key pick that includes a blocked column would fill its key only in part.
      if (Object.keys(values).some((key) => bulk.blocked(key) !== null)) return;
      stageOnRows(store, rows, values);
    },
  };
  return bulk;
}

export interface BulkLoadInput {
  store: EditStore;
  source: Pick<RowSource, 'rowCount' | 'ensureRange' | 'getRow'>;
  selected: { rows: number[]; total: number };
  structure: UniqueSource | null;
  /** The owner's key columns (table names). */
  keyColumns?: readonly string[];
  canEdit: () => boolean;
  /** Called once missing rows have arrived: the owner publishes its active row again. */
  loaded: () => void;
}

/** Runs of consecutive rows among `rows` (sorted) that `missing` says aren't loaded, as [start, end) spans. */
function missingRuns(rows: readonly number[], missing: (row: number) => boolean): [number, number][] {
  const runs: [number, number][] = [];
  for (const row of rows) {
    if (!missing(row)) continue;
    const last = runs.at(-1);
    if (last && last[1] === row) last[1] = row + 1;
    else runs.push([row, row + 1]);
  }
  return runs;
}

/** What an owner calls each time it publishes its active row: the bulk edit of two or more selected rows when it can
 *  edit, once the grid has them. Only the selected rows not fetched yet are fetched, run by run and once per
 *  selection; until they arrive there is no bulk. Over the limit nothing is fetched (nothing can be edited). The same
 *  bulk comes back while the rows, the staged state and the structure are unchanged, so its values are computed once. */
export function createBulkLoader(): (input: BulkLoadInput) => ActiveRowBulk | undefined {
  let fetching: string | null = null;
  let last: { key: string; state: unknown; structure: unknown; bulk: ActiveRowBulk } | null = null;
  return (input) => {
    const { store, source, selected } = input;
    if (selected.total < 2 || !input.canEdit()) return undefined;
    const key = `${selected.total}:${selected.rows.join(',')}`;
    const make = (): ActiveRowBulk => {
      fetching = null;
      if (last?.key === key && last.state === store.state.value && last.structure === input.structure)
        return last.bulk;
      const bulk = createActiveRowBulk({
        store,
        selected,
        structure: input.structure,
        ...(input.keyColumns ? { keyColumns: input.keyColumns } : {}),
        canEdit: input.canEdit,
      });
      last = { key, state: store.state.value, structure: input.structure, bulk };
      return bulk;
    };
    if (selected.total > MAX_SELECTED_ROWS) return make();
    const originals = store.snapshot().originals;
    const runs = missingRuns(
      selected.rows,
      (row) => row < source.rowCount.value && source.getRow(row) === undefined && !originals.has(row),
    );
    if (runs.length === 0) return make();
    if (fetching !== key) {
      fetching = key;
      void Promise.all(runs.map(([start, end]) => source.ensureRange(start, end))).then(input.loaded, () => {
        fetching = null;
      });
    }
    return undefined;
  };
}
