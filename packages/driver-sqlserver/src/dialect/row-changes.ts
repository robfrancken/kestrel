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
import { qualify, quoteIdentifier } from './quote';

// Dialect.rowChanges for T-SQL (spec 02 §2.7, WP 5.3 plan §2.9, Review Focus 6): INSERT, UPDATE and DELETE keyed on
// the key columns, with OUTPUT for the changed rows when asked. SQL Server refuses a bare OUTPUT on a table with an
// enabled trigger, so there the rows go INTO a table variable that the batch then selects. Columns are written in
// table order, keys in `keyColumns` order, so the SQL never depends on how the input objects were built.

/** rowversion (`timestamp`) and computed columns: the server writes them. */
const serverWritten = (column: ColumnDef): boolean =>
  column.generated !== null || /^(rowversion|timestamp)$/i.test(column.dataType);
const isIdentity = (column: ColumnDef): boolean => column.identity !== null || column.autoIncrement;

/**
 * The table variable's type for a column: its base type, quoted, with its size, so a user-defined type's text never
 * reaches the batch; a rowversion's value is binary(8).
 */
function holderType(column: ColumnDef): string {
  const base = column.baseType;
  if (/^(rowversion|timestamp)$/i.test(base)) return 'binary(8)';
  let size = '';
  if (/^(n?(var)?char|(var)?binary)$/i.test(base)) size = `(${column.length ?? 'max'})`;
  else if (/^(decimal|numeric)$/i.test(base) && column.precision !== null)
    size = `(${column.precision},${column.scale ?? 0})`;
  else if (/^(datetime2|time|datetimeoffset)$/i.test(base) && column.scale !== null)
    size = `(${column.scale})`;
  return `${quoteIdentifier(base)}${size}`;
}

export function rowChangesSql(input: {
  ref: ObjectRef;
  structure: TableStructure;
  keyColumns: string[];
  changes: RowChange[];
  returning: boolean;
}): string[] {
  const table = qualify(input.ref);
  const byName = new Map(input.structure.columns.map((c) => [c.name, c]));
  const triggered = input.returning && input.structure.triggers.some((trigger) => trigger.enabled);

  const writable = (names: string[]): ColumnDef[] =>
    names
      .map((name) => {
        const column = byName.get(name);
        if (!column) throw suiteError('INVALID_INPUT', `The table has no column "${name}".`);
        return column;
      })
      .filter((column) => !serverWritten(column))
      .sort((a, b) => a.ordinal - b.ordinal || (a.name < b.name ? -1 : 1));
  const value = (row: Record<string, EditValue>, column: ColumnDef) => literal(row[column.name] ?? null);
  const whereKey = (key: Record<string, CellValue>): string => {
    const names = input.keyColumns.filter((name) => Object.hasOwn(key, name));
    if (names.length === 0 || names.length !== Object.keys(key).length)
      throw suiteError('INVALID_INPUT', 'A row change needs a value for every key column, and only those.');
    return names
      .map((name) => {
        const v = key[name] ?? null;
        return v === null ? `${quoteIdentifier(name)} IS NULL` : `${quoteIdentifier(name)} = ${literal(v)}`;
      })
      .join(' AND ');
  };
  /** `OUTPUT inserted.*`, `INTO @out` where a trigger forbids a bare OUTPUT; nothing without returning. */
  const output = (rows: 'inserted' | 'deleted') =>
    input.returning ? ` OUTPUT ${rows}.*${triggered ? ' INTO @out' : ''}` : '';
  /** With a trigger, the change runs between declaring @out and selecting it, all in one batch. */
  const batch = (sql: string): string => {
    if (!triggered) return sql;
    const columns = [...input.structure.columns]
      .sort((a, b) => a.ordinal - b.ordinal)
      .map((column) => `${quoteIdentifier(column.name)} ${holderType(column)} NULL`);
    return `DECLARE @out TABLE (${columns.join(', ')}); ${sql}; SELECT * FROM @out;`;
  };

  return input.changes.map((change) => {
    switch (change.op) {
      case 'insert': {
        const columns = writable(Object.keys(change.values));
        if (columns.length === 0) return batch(`INSERT INTO ${table}${output('inserted')} DEFAULT VALUES`);
        const insert =
          `INSERT INTO ${table} (${columns.map((c) => quoteIdentifier(c.name)).join(', ')})${output('inserted')}` +
          ` VALUES (${columns.map((c) => value(change.values, c)).join(', ')})`;
        // A value for an identity column is stored as given; that needs ALTER on the table, which the server checks.
        return batch(
          columns.some(isIdentity)
            ? `SET IDENTITY_INSERT ${table} ON; ${insert}; SET IDENTITY_INSERT ${table} OFF`
            : insert,
        );
      }
      case 'update': {
        const columns = writable(Object.keys(change.set));
        if (columns.length === 0)
          throw suiteError('INVALID_INPUT', 'An update needs at least one column to set.');
        const set = columns.map((c) => `${quoteIdentifier(c.name)} = ${value(change.set, c)}`).join(', ');
        return batch(`UPDATE ${table} SET ${set}${output('inserted')} WHERE ${whereKey(change.key)}`);
      }
      case 'delete':
        return batch(`DELETE FROM ${table}${output('deleted')} WHERE ${whereKey(change.key)}`);
      default:
        throw suiteError('INVALID_INPUT', 'Unknown row change.');
    }
  });
}
