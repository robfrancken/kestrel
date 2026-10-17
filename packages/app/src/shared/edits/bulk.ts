import type { CellValue, EditValue, TableStructure } from '@suite/contracts';
import type { RowSource } from '@suite/grid';

import type { ActiveRowBulk } from '#app/shell/types';
import { fetchRows } from './selection';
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

/** Table column names that can't take one value on several rows: the primary key, single-column uniques and
 *  single-column unique indexes (expression indexes excluded). */
export function uniqueColumns(
  structure: Pick<TableStructure, 'primaryKey' | 'uniques' | 'indexes'> | null,
): ReadonlySet<string> {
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

/** The ActiveRowBulk an owner publishes: rows without deleted ones, counts, valueOf (memoised per store state),
 *  blocked (by EditColumn.name), setValues → stageOnRows. */
export function createActiveRowBulk(input: {
  store: EditStore;
  selected: { rows: number[]; total: number };
  structure: TableStructure | null;
  /** Checked again when values are set: the owner may have stopped allowing edits (a page loading). */
  canEdit?: () => boolean;
}): ActiveRowBulk {
  const { store, selected } = input;
  const deleted = store.state.value.deleted;
  const rows = selected.rows.filter((row) => !deleted.has(row));
  const unique = uniqueColumns(input.structure);
  const nameOf = (key: string): string | undefined => store.columns().find((c) => c.key === key)?.name;
  let seen = store.state.value;
  let memo = new Map<string, BulkValue>();

  const bulk: ActiveRowBulk = {
    rows,
    skipped: { deleted: selected.rows.length - rows.length, overLimit: selected.total - selected.rows.length },
    valueOf(columnKey) {
      if (store.state.value !== seen) {
        seen = store.state.value;
        memo = new Map();
      }
      let found = memo.get(columnKey);
      if (!found) {
        found = bulkValues(store, rows, columnKey);
        memo.set(columnKey, found);
      }
      return found;
    },
    blocked(columnKey) {
      const name = nameOf(columnKey);
      return name !== undefined && unique.has(name) ? 'unique' : null;
    },
    setValues(values) {
      if (input.canEdit && !input.canEdit()) return;
      const allowed = Object.fromEntries(Object.entries(values).filter(([key]) => bulk.blocked(key) === null));
      stageOnRows(store, rows, allowed);
    },
  };
  return bulk;
}

export interface BulkLoadInput {
  store: EditStore;
  source: Pick<RowSource, 'rowCount' | 'ensureRange' | 'getRow'>;
  selected: { rows: number[]; total: number };
  structure: TableStructure | null;
  canEdit: () => boolean;
  /** Called once missing rows have arrived: the owner publishes its active row again. */
  loaded: () => void;
}

/** What an owner calls each time it publishes its active row: the bulk edit of two or more selected rows when it can
 *  edit, once the grid has them. Selected rows not fetched yet are fetched first (once per selection), as duplicate
 *  and delete do; until they arrive there is no bulk. */
export function createBulkLoader(): (input: BulkLoadInput) => ActiveRowBulk | undefined {
  let fetching: string | null = null;
  return (input) => {
    const { store, source, selected } = input;
    if (selected.total < 2 || !input.canEdit()) return undefined;
    const originals = store.snapshot().originals;
    const missing = selected.rows.some(
      (row) => row < source.rowCount.value && source.getRow(row) === undefined && !originals.has(row),
    );
    if (!missing) {
      fetching = null;
      return createActiveRowBulk({ store, selected, structure: input.structure, canEdit: input.canEdit });
    }
    const key = `${selected.rows[0]}:${selected.rows.at(-1)}:${selected.rows.length}:${selected.total}`;
    if (fetching !== key) {
      fetching = key;
      void fetchRows(source, selected.rows).then(input.loaded, () => (fetching = null));
    }
    return undefined;
  };
}
