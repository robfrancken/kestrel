import type { CellValue, QueryBinding } from '@suite/contracts';
import { quoteIdentifier, type SqlDialect } from '@suite/sql-tools';

import type { EditStore } from '#app/shared/edits';
import { phpValue } from './php';

// Workflows #3 and #4 (suite principles §5.3) from the shared staged-edit store, as the table browser and an editable
// query result both have it: a row's key ("Open this row as a model"), and the staged change a model can apply in one
// go ("Fix this through the app"): changed rows only, all changed the same way, with values PHP can carry.

/** Why the staged edits can't go through the app: new or deleted rows, rows changed differently, DEFAULT or binary. */
export type FixBlock = 'notUpdates' | 'differentChanges' | 'notValues';

export type FixPlan =
  { keys: Record<string, CellValue>[]; changes: Record<string, CellValue> } | { block: FixBlock };

const carried = (cells: Record<string, unknown>): cells is Record<string, CellValue> =>
  Object.values(cells).every(
    (value) =>
      !(typeof value === 'object' && value !== null && '$default' in value) &&
      phpValue(value as CellValue) !== null,
  );

/** A source row's key, as it was before any edit; null for a new row, no key, or a key no PHP literal carries. */
export function rowKey(
  store: EditStore,
  row: number,
  keyColumns: readonly string[],
): Record<string, CellValue> | null {
  if (keyColumns.length === 0 || row >= store.rowCount()) return null;
  const values = store.snapshot().originals.get(row) ?? store.rowValues(row);
  const columns = store.columns();
  if (!values) return null;
  const key: Record<string, CellValue> = {};
  for (const name of keyColumns) {
    const index = columns.findIndex((column) => column.name === name);
    if (index < 0) return null;
    key[name] = values[index] ?? null;
  }
  return carried(key) ? key : null;
}

/** The staged updates as one change and the keys of the rows it applies to, or why they aren't that. */
export function fixPlan(store: EditStore, keyColumns: readonly string[]): FixPlan {
  const staged = store.snapshot();
  if (staged.inserted.length > 0 || staged.deleted.size > 0 || keyColumns.length === 0)
    return { block: 'notUpdates' };
  const updates = store
    .toRowChanges(keyColumns)
    .flatMap((change) => (change.op === 'update' ? [change] : []));
  const [first] = updates;
  if (first === undefined) return { block: 'notUpdates' };
  // toRowChanges writes each row's columns in column order, so the same change is the same text.
  const shared = JSON.stringify(first.set);
  if (updates.some((change) => JSON.stringify(change.set) !== shared)) return { block: 'differentChanges' };
  const changes = first.set;
  if (!carried(changes) || !updates.every((change) => carried(change.key))) return { block: 'notValues' };
  return { keys: updates.map((change) => change.key), changes };
}

/** A key value as a binding for the core's inliner; undefined when it has none. */
function binding(value: CellValue): QueryBinding | undefined {
  if (value === null || typeof value !== 'object') return value;
  return 'v' in value && typeof value.v === 'string' ? value.v : undefined;
}

/**
 * The WHERE that names exactly these rows, with `?` for each value (NULL as IS NULL), for the core's inliner to fill in
 * through the connection's dialect. Null when a key value can't be bound.
 */
export function whereFor(
  keys: readonly Record<string, CellValue>[],
  dialect: SqlDialect,
): { sql: string; bindings: QueryBinding[] } | null {
  const columns = Object.keys(keys[0] ?? {});
  if (columns.length === 0) return null;
  const rows: QueryBinding[][] = [];
  for (const key of keys) {
    const row = columns.map((column) => binding(key[column] ?? null));
    if (row.some((value) => value === undefined)) return null;
    rows.push(row as QueryBinding[]);
  }
  const names = columns.map((column) => quoteIdentifier(column, dialect));
  const [only] = names;
  if (only !== undefined && names.length === 1 && rows.length > 1 && rows.every(([value]) => value !== null))
    return { sql: `${only} IN (${rows.map(() => '?').join(', ')})`, bindings: rows.flat() };
  const bindings: QueryBinding[] = [];
  const terms = rows.map((row) => {
    const term = row
      .map((value, i) => {
        if (value === null) return `${names[i] ?? ''} IS NULL`;
        bindings.push(value);
        return `${names[i] ?? ''} = ?`;
      })
      .join(' AND ');
    return names.length > 1 && rows.length > 1 ? `(${term})` : term;
  });
  return { sql: terms.join(' OR '), bindings };
}
