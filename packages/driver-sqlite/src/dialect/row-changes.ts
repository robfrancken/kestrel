import type { CellValue, EditValue, ObjectRef, RowChange, TableStructure } from '@suite/contracts';

import { literal } from './literals';
import { qualify, quoteIdentifier } from './quote';

// Grid edits as SQL (spec 02 §7.5, WP 1.3 item 8): one statement per change, keyed by the key columns, with
// `RETURNING *` when asked (SQLite ≥ 3.35). Columns set to `{ $default: true }` are left out of INSERT, because
// SQLite's VALUES has no DEFAULT keyword.

const isDefault = (value: EditValue): boolean =>
  value !== null && typeof value === 'object' && '$default' in value;

function keyWhere(key: Record<string, CellValue>, keyColumns: string[]): string {
  const names = keyColumns.length > 0 ? keyColumns : Object.keys(key);
  return names
    .map((name) => {
      const value = key[name] ?? null;
      return value === null
        ? `${quoteIdentifier(name)} IS NULL`
        : `${quoteIdentifier(name)} = ${literal(value)}`;
    })
    .join(' AND ');
}

export function rowChanges(input: {
  ref: ObjectRef;
  structure: TableStructure;
  keyColumns: string[];
  changes: RowChange[];
  returning: boolean;
}): string[] {
  const table = qualify(input.ref);
  const returning = input.returning ? ' RETURNING *' : '';
  const columnOf = (name: string) => input.structure.columns.find((c) => c.name === name);
  return input.changes.map((change) => {
    switch (change.op) {
      case 'insert': {
        const entries = Object.entries(change.values).filter(([, value]) => !isDefault(value));
        if (entries.length === 0) return `INSERT INTO ${table} DEFAULT VALUES${returning}`;
        const names = entries.map(([name]) => quoteIdentifier(name)).join(', ');
        const values = entries.map(([name, value]) => literal(value, columnOf(name))).join(', ');
        return `INSERT INTO ${table} (${names}) VALUES (${values})${returning}`;
      }
      case 'update': {
        const set = Object.entries(change.set)
          .map(([name, value]) => `${quoteIdentifier(name)} = ${literal(value, columnOf(name))}`)
          .join(', ');
        return `UPDATE ${table} SET ${set} WHERE ${keyWhere(change.key, input.keyColumns)}${returning}`;
      }
      case 'delete':
        return `DELETE FROM ${table} WHERE ${keyWhere(change.key, input.keyColumns)}${returning}`;
    }
  });
}
