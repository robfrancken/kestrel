import type { CellValue, QueryBinding } from '@suite/contracts';
import { quoteIdentifier, type SqlDialect } from '@suite/sql-tools';

import type { EditColumn, EditStore } from '#app/shared/edits';
import { castSafe, phpValue, plainColumn } from './php';

// Workflows #3 and #4 (suite principles §5.3) from the shared staged-edit store, as the table browser and an editable
// query result both have it: a row's key ("Open this row as a model"), and the staged change a model can apply in one
// go ("Fix this through the app"): changed rows only, all changed the same way, with values PHP can carry and the
// model's casts leave as they are, by a key of one column (`save()` updates by the model's one primary key).

/**
 * Why the staged edits can't go through the app: new or deleted rows, a key of several columns, rows changed
 * differently, DEFAULT, binary, JSON or time-zone values, or a column name Laravel reads as more than a name.
 */
export type FixBlock = 'notUpdates' | 'compositeKey' | 'differentChanges' | 'notValues' | 'columnName';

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

/** A JSON column, or a timestamp with a time zone: the model's casts would change its value on the way. */
const castChanged = (column: EditColumn | undefined): boolean =>
  column?.kind === 'json' || /(tz|with time zone)$/i.test(column?.typeName ?? '');

/** The staged updates as one change and the keys of the rows it applies to, or why they aren't that. */
export function fixPlan(store: EditStore, keyColumns: readonly string[]): FixPlan {
  const staged = store.snapshot();
  if (staged.inserted.length > 0 || staged.deleted.size > 0 || keyColumns.length === 0)
    return { block: 'notUpdates' };
  if (keyColumns.length > 1) return { block: 'compositeKey' };
  const updates = store
    .toRowChanges(keyColumns)
    .flatMap((change) => (change.op === 'update' ? [change] : []));
  const [first] = updates;
  if (first === undefined) return { block: 'notUpdates' };
  // toRowChanges writes each row's columns in column order, so the same change is the same text.
  const shared = JSON.stringify(first.set);
  if (updates.some((change) => JSON.stringify(change.set) !== shared)) return { block: 'differentChanges' };
  const changes = first.set;
  const columns = store.columns();
  const changed = Object.keys(changes);
  if (
    !carried(changes) ||
    !Object.values(changes).every(castSafe) ||
    changed.some((name) => castChanged(columns.find((column) => column.name === name))) ||
    !updates.every((change) => carried(change.key))
  )
    return { block: 'notValues' };
  if (!changed.every(plainColumn)) return { block: 'columnName' };
  return { keys: updates.map((change) => change.key), changes };
}

/** Numeric text the SQL can hold as it is: digits, a sign and a point, nothing else. */
const NUMERIC = /^-?\d+(\.\d+)?$/;

interface Slot {
  sql: string;
  binding?: QueryBinding;
}

/**
 * A non-null key value in the SQL: a bigint or decimal as its digits, unquoted (MySQL compares a number with text as
 * doubles, matching neighbouring ids), else `?` and its binding for the core's inliner; undefined when it has neither.
 */
function slot(value: Exclude<CellValue, null>): Slot | undefined {
  if (typeof value !== 'object') return { sql: '?', binding: value };
  if ((value.$t === 'bigint' || value.$t === 'decimal') && NUMERIC.test(value.v)) return { sql: value.v };
  return 'v' in value && typeof value.v === 'string' ? { sql: '?', binding: value.v } : undefined;
}

/**
 * The WHERE that names exactly these rows, with `?` for each value bound (NULL as IS NULL), for the core's inliner to
 * fill in through the connection's dialect. Several rows by OR are wrapped in parentheses, so whatever Laravel adds
 * (a global scope) applies to every row. Null when a key value can't be written.
 */
export function whereFor(
  keys: readonly Record<string, CellValue>[],
  dialect: SqlDialect,
): { sql: string; bindings: QueryBinding[] } | null {
  const columns = Object.keys(keys[0] ?? {});
  if (columns.length === 0) return null;
  // null: IS NULL.
  const rows: (Slot | null | undefined)[][] = keys.map((key) =>
    columns.map((column) => {
      const value = key[column] ?? null;
      return value === null ? null : slot(value);
    }),
  );
  if (rows.some((row) => row.includes(undefined))) return null;
  const bindings: QueryBinding[] = [];
  const put = (value: Slot): string => {
    if ('binding' in value) bindings.push(value.binding ?? null);
    return value.sql;
  };
  const names = columns.map((column) => quoteIdentifier(column, dialect));
  const [only] = names;
  const firsts = rows.map(([value]) => value);
  if (only !== undefined && names.length === 1 && rows.length > 1 && firsts.every((value) => value != null))
    return { sql: `${only} IN (${firsts.map((value) => put(value)).join(', ')})`, bindings };
  const terms = rows.map((row) => {
    const term = row
      .map((value, i) => (value ? `${names[i] ?? ''} = ${put(value)}` : `${names[i] ?? ''} IS NULL`))
      .join(' AND ');
    return names.length > 1 && rows.length > 1 ? `(${term})` : term;
  });
  return { sql: terms.length > 1 ? `(${terms.join(' OR ')})` : (terms[0] ?? ''), bindings };
}
