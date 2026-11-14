import {
  suiteError,
  type ColumnDefinition,
  type ObjectRef,
  type StructureOperation,
  type TableChange,
  type TableDefinition,
  type TableStructure,
} from '@suite/contracts';
import type { StructureStatements } from '@suite/driver-api';

import { literal } from './literals';
import { qualify, quoteIdentifier, stringLiteral } from './quote';
import { clickhouseType } from './types';

// Structure changes (WP 5.5 plan §2.12, §2.13), as the 2.46.0 capabilities list them: columns, comments, MergeTree
// tables, databases, and dropping, renaming and truncating objects, one statement each with its warning. Nothing runs
// in a transaction. Every other change is refused with UNSUPPORTED, naming it, so a caller that ignores the
// capabilities never gets a statement that does something else.

const unsupported = (what: string) =>
  suiteError('UNSUPPORTED', `ClickHouse tables here don’t take ${what}.`, {
    hint: 'Write the ALTER TABLE statement in a query.',
  });

const WARN = {
  addColumn: 'Existing rows get the default when read; nothing is rewritten.',
  dropColumn: 'This rewrites every part that holds the column, in the background.',
  renameColumn: 'ClickHouse refuses to rename a column in the sorting, primary or partition key.',
  createTable:
    'The table uses the MergeTree engine, sorted by its primary key. ClickHouse keys aren’t unique.',
} as const;

const result = (statements: string[], warnings: string[] = []): StructureStatements => ({
  statements,
  warnings,
  transactional: false,
});

function defaultSql(column: ColumnDefinition): string {
  const value = column.default;
  if (value.kind === 'none') return '';
  if (value.kind === 'null') return ' DEFAULT NULL';
  return ` DEFAULT ${value.kind === 'literal' ? literal(value.value) : value.sql}`;
}

const commentSql = (comment: string | null): string =>
  comment === null ? '' : ` COMMENT ${stringLiteral(comment)}`;

function columnSql(column: ColumnDefinition): string {
  return `${quoteIdentifier(column.name)} ${clickhouseType(column.dataType, column.nullable)}${defaultSql(column)}${commentSql(column.comment)}`;
}

/** An existing column as a definition, for comparing what an alterColumn changes. */
function definitionOf(current: TableStructure | null, name: string): ColumnDefinition | null {
  const column = current?.columns.find((c) => c.name === name);
  if (column === undefined) return null;
  return {
    name: column.name,
    dataType: column.dataType,
    nullable: column.nullable,
    default: column.default === null ? { kind: 'none' } : { kind: 'expression', sql: column.default },
    autoIncrement: column.autoIncrement,
    comment: column.comment,
    collation: column.collation,
  };
}

function alterColumn(
  table: string,
  name: string,
  next: ColumnDefinition,
  current: TableStructure | null,
): string[] {
  const before = definitionOf(current, name);
  if (before === null) throw suiteError('NOT_FOUND', `The table has no column ${name}.`);
  const same = (a: ColumnDefinition) => [
    clickhouseType(a.dataType, a.nullable),
    defaultSql(a),
    a.name,
    a.autoIncrement,
  ];
  // Only a comment changes here (alterColumnParts: ['comment']).
  if (JSON.stringify(same(next)) !== JSON.stringify(same(before)))
    throw suiteError(
      'UNSUPPORTED',
      'ClickHouse changes a column’s type or default with a mutation that rewrites the table.',
      {
        hint: 'Run ALTER TABLE … MODIFY COLUMN in a query.',
      },
    );
  if (next.comment === before.comment) return [];
  return [
    `ALTER TABLE ${table} COMMENT COLUMN ${quoteIdentifier(name)} ${stringLiteral(next.comment ?? '')}`,
  ];
}

function change(ref: ObjectRef, c: TableChange, current: TableStructure | null): StructureStatements {
  const table = qualify(ref);
  switch (c.kind) {
    case 'addColumn':
      return result([`ALTER TABLE ${table} ADD COLUMN ${columnSql(c.column)}`], [WARN.addColumn]);
    case 'dropColumn':
      return result([`ALTER TABLE ${table} DROP COLUMN ${quoteIdentifier(c.name)}`], [WARN.dropColumn]);
    case 'renameColumn':
      return result(
        [`ALTER TABLE ${table} RENAME COLUMN ${quoteIdentifier(c.name)} TO ${quoteIdentifier(c.newName)}`],
        [WARN.renameColumn],
      );
    case 'alterColumn':
      return result(alterColumn(table, c.name, c.column, current));
    case 'setComment':
      return result([`ALTER TABLE ${table} MODIFY COMMENT ${stringLiteral(c.comment ?? '')}`]);
    default:
      throw unsupported(`${c.kind} changes`);
  }
}

function createTable(t: TableDefinition): StructureStatements {
  if (t.indexes.length > 0) throw unsupported('plain indexes');
  if (t.foreignKeys.length > 0) throw unsupported('foreign keys');
  if (t.uniques.length > 0) throw unsupported('unique constraints');
  const parts = [
    ...t.columns.map(columnSql),
    ...t.checks.map(
      (check, i) =>
        `CONSTRAINT ${quoteIdentifier(check.name ?? `${t.name}_check_${i + 1}`)} CHECK ${check.expression}`,
    ),
  ];
  const key =
    t.primaryKey === null || t.primaryKey.length === 0
      ? 'tuple()'
      : `(${t.primaryKey.map(quoteIdentifier).join(', ')})`;
  return result(
    [
      `CREATE TABLE ${qualify(t)} (${parts.join(', ')}) ENGINE = MergeTree ORDER BY ${key}${commentSql(t.comment)}`,
    ],
    [WARN.createTable],
  );
}

function dropObject(ref: ObjectRef): string {
  switch (ref.kind) {
    case 'database':
      return `DROP DATABASE ${quoteIdentifier(ref.name)} SYNC`;
    case 'view':
    case 'materializedView':
      return `DROP VIEW ${qualify(ref)}`;
    case 'function':
      return `DROP FUNCTION ${quoteIdentifier(ref.name)}`;
    case 'table':
      return `DROP TABLE ${qualify(ref)}`;
    default:
      throw unsupported(`dropping a ${ref.kind}`);
  }
}

function renameObject(ref: ObjectRef, newName: string): string {
  if (ref.kind === 'database')
    return `RENAME DATABASE ${quoteIdentifier(ref.name)} TO ${quoteIdentifier(newName)}`;
  if (ref.kind !== 'table' && ref.kind !== 'view' && ref.kind !== 'materializedView')
    throw unsupported(`renaming a ${ref.kind}`);
  return `RENAME TABLE ${qualify(ref)} TO ${qualify({ database: ref.database, name: newName })}`;
}

export function structureSql(op: StructureOperation, current: TableStructure | null): StructureStatements {
  switch (op.kind) {
    case 'alterTable': {
      const parts = op.changes.map((c) => change(op.ref, c, current));
      return result(
        parts.flatMap((p) => p.statements),
        [...new Set(parts.flatMap((p) => p.warnings))],
      );
    }
    case 'createTable':
      return createTable(op.table);
    case 'dropObject':
      return result([dropObject(op.ref)]);
    case 'truncateTable':
      return result([`TRUNCATE TABLE ${qualify(op.ref)}`]);
    case 'renameObject':
      return result([renameObject(op.ref, op.newName)]);
    case 'createDatabase':
      return result([`CREATE DATABASE ${quoteIdentifier(op.name)}`]);
    case 'createSchema':
      throw suiteError('UNSUPPORTED', 'ClickHouse has databases, not schemas.');
  }
}
