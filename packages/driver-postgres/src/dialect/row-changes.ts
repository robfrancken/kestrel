import {
  suiteError,
  type CellValue,
  type ColumnDef,
  type EditValue,
  type ObjectRef,
  type RowChange,
  type TableStructure,
} from '@suite/contracts';

import { literal } from './literals';
import { qualify, quoteIdentifier, type StandardStrings } from './quote';

// Dialect.rowChanges (spec 02 §2.7 and §7.5, WP 1.1 item 8). Columns are written in table order (ordinal), keys in
// `keyColumns` order, so the SQL never depends on how the input objects were built.

export function rowChangesSql(
  input: {
    ref: ObjectRef;
    structure: TableStructure;
    keyColumns: string[];
    changes: RowChange[];
    returning: boolean;
  },
  standardStrings: StandardStrings,
): string[] {
  const table = qualify(input.ref);
  const byName = new Map(input.structure.columns.map((c) => [c.name, c]));
  const returning = input.returning ? ' RETURNING *' : '';

  const ordered = (names: string[]): ColumnDef[] =>
    names
      .map((name) => {
        const column = byName.get(name);
        if (!column) throw suiteError('INVALID_INPUT', `The table has no column "${name}".`);
        return column;
      })
      .sort((a, b) => a.ordinal - b.ordinal || (a.name < b.name ? -1 : 1));
  const value = (row: Record<string, EditValue>, column: ColumnDef) =>
    literal(row[column.name] ?? null, standardStrings, column);
  const where = (key: Record<string, CellValue>): string => {
    const names = input.keyColumns.filter((name) => Object.hasOwn(key, name));
    if (names.length === 0 || names.length !== Object.keys(key).length)
      throw suiteError('INVALID_INPUT', 'A row change needs a value for every key column, and only those.');
    return names
      .map((name) => {
        const v = key[name] ?? null;
        return v === null
          ? `${quoteIdentifier(name)} IS NULL`
          : `${quoteIdentifier(name)} = ${literal(v, standardStrings, byName.get(name))}`;
      })
      .join(' AND ');
  };

  return input.changes.map((change) => {
    switch (change.op) {
      case 'insert': {
        const columns = ordered(Object.keys(change.values));
        if (columns.length === 0) return `INSERT INTO ${table} DEFAULT VALUES${returning}`;
        return (
          `INSERT INTO ${table} (${columns.map((c) => quoteIdentifier(c.name)).join(', ')})` +
          ` VALUES (${columns.map((c) => value(change.values, c)).join(', ')})${returning}`
        );
      }
      case 'update': {
        const columns = ordered(Object.keys(change.set));
        if (columns.length === 0)
          throw suiteError('INVALID_INPUT', 'An update needs at least one column to set.');
        const set = columns.map((c) => `${quoteIdentifier(c.name)} = ${value(change.set, c)}`).join(', ');
        return `UPDATE ${table} SET ${set} WHERE ${where(change.key)}${returning}`;
      }
      case 'delete':
        return `DELETE FROM ${table} WHERE ${where(change.key)}`;
      default:
        throw suiteError('INVALID_INPUT', 'Unknown row change.');
    }
  });
}
