import {
  suiteError,
  type CellValue,
  type EditValue,
  type ObjectRef,
  type RowChange,
  type TableStructure,
} from '@suite/contracts';

import { quoteIdentifier as q, qualify } from './quote';

// Grid edits (WP 1.2 item 10). MySQL has no RETURNING: the core re-selects the row by key, using lastInsertId for
// an auto-increment key. MariaDB 10.5+ has INSERT … RETURNING * and DELETE … RETURNING *, but not UPDATE.
// UPDATE and DELETE carry LIMIT 1, so a key that turns out not to be unique (tables without a primary key are
// keyed on every column) still changes one row.

export interface RowChangeInput {
  ref: ObjectRef;
  structure: TableStructure;
  keyColumns: string[];
  changes: RowChange[];
  returning: boolean;
}

/** Key columns in `keyColumns` order, then any others the key names. */
function keyEntries(key: Record<string, CellValue>, keyColumns: string[]): [string, CellValue][] {
  const names = [
    ...keyColumns.filter((c) => c in key),
    ...Object.keys(key).filter((c) => !keyColumns.includes(c)),
  ];
  if (names.length === 0) throw suiteError('INVALID_INPUT', 'A row change needs a key.');
  return names.map((name) => [name, key[name] ?? null]);
}

export function rowChangesSql(
  input: RowChangeInput,
  lit: (value: EditValue) => string,
  canReturn: boolean,
): string[] {
  const table = qualify(input.ref);
  const returning = input.returning && canReturn ? ' RETURNING *' : '';
  const where = (key: Record<string, CellValue>) =>
    keyEntries(key, input.keyColumns)
      .map(([name, value]) => (value === null ? `${q(name)} IS NULL` : `${q(name)} = ${lit(value)}`))
      .join(' AND ');
  return input.changes.map((change) => {
    switch (change.op) {
      case 'insert': {
        const names = Object.keys(change.values);
        return `INSERT INTO ${table} (${names.map(q).join(', ')}) VALUES (${names
          .map((n) => lit(change.values[n] ?? null))
          .join(', ')})${returning}`;
      }
      case 'update': {
        const names = Object.keys(change.set);
        if (names.length === 0) throw suiteError('INVALID_INPUT', 'An update needs at least one column.');
        const set = names.map((n) => `${q(n)} = ${lit(change.set[n] ?? null)}`).join(', ');
        return `UPDATE ${table} SET ${set} WHERE ${where(change.key)} LIMIT 1`;
      }
      case 'delete':
        return `DELETE FROM ${table} WHERE ${where(change.key)} LIMIT 1${returning}`;
    }
  });
}
