import { suiteError, type TableStructure } from '@suite/contracts';

import { DEFAULT_CONSTRAINT_INFO } from '../dialect';
import { qualify, quoteIdentifier, stringLiteral } from '../dialect/quote';

// A table's DDL, written from its structure (WP 5.3 plan §2.13): CREATE TABLE with its columns, defaults as named
// constraints, identity, computed columns and the primary key; then its indexes, foreign keys, checks and
// MS_Description comments. Each statement ends with `;`, and a GO line follows each, so the script runs batch by batch.

const FK_ACTIONS = {
  noAction: 'NO ACTION',
  restrict: 'NO ACTION',
  cascade: 'CASCADE',
  setNull: 'SET NULL',
  setDefault: 'SET DEFAULT',
} as const;

const list = (names: readonly (string | null)[]) =>
  names.map((name) => quoteIdentifier(name ?? '')).join(', ');

/** `EXEC sys.sp_addextendedproperty` of a table's or a column's MS_Description. */
function description(t: TableStructure, column: string | null, text: string): string {
  const args = [
    `@name = N'MS_Description'`,
    `@value = ${stringLiteral(text)}`,
    `@level0type = N'SCHEMA'`,
    `@level0name = ${stringLiteral(t.ref.schema ?? 'dbo')}`,
    `@level1type = N'TABLE'`,
    `@level1name = ${stringLiteral(t.ref.name)}`,
  ];
  if (column !== null) args.push(`@level2type = N'COLUMN'`, `@level2name = ${stringLiteral(column)}`);
  return `EXEC sys.sp_addextendedproperty ${args.join(', ')};`;
}

export function tableDdl(t: TableStructure): string {
  const name = qualify({ database: null, schema: t.ref.schema, name: t.ref.name });
  const lines = t.columns.map((c) => {
    if (c.generated)
      return `${quoteIdentifier(c.name)} AS (${c.generated.expression})${c.generated.stored ? ' PERSISTED' : ''}`;
    let sql = `${quoteIdentifier(c.name)} ${c.dataType}`;
    if (c.collation) sql += ` COLLATE ${c.collation}`;
    if (c.autoIncrement) sql += ' IDENTITY(1,1)';
    sql += c.nullable ? ' NULL' : ' NOT NULL';
    const constraint = t.info[DEFAULT_CONSTRAINT_INFO(c.name)];
    if (c.default !== null)
      sql += `${constraint ? ` CONSTRAINT ${quoteIdentifier(constraint)}` : ''} DEFAULT ${c.default}`;
    return sql;
  });
  const primary = t.indexes.find((index) => index.primary);
  if (primary)
    lines.push(
      `CONSTRAINT ${quoteIdentifier(primary.name)} PRIMARY KEY ${primary.method === 'nonclustered' ? 'NONCLUSTERED ' : ''}(${list(primary.columns.map((c) => c.name))})`,
    );
  for (const unique of t.uniques)
    lines.push(`CONSTRAINT ${quoteIdentifier(unique.name)} UNIQUE (${list(unique.columns)})`);
  const statements = [`CREATE TABLE ${name} (\n    ${lines.join(',\n    ')}\n);`];
  const constraintIndexes = new Set(t.uniques.map((unique) => unique.name));
  for (const index of t.indexes) {
    if (index.primary || constraintIndexes.has(index.name)) continue;
    const columns = index.columns.map(
      (c) => `${quoteIdentifier(c.name ?? '')} ${c.order === 'desc' ? 'DESC' : 'ASC'}`,
    );
    statements.push(
      `CREATE ${index.unique ? 'UNIQUE ' : ''}${index.method === 'clustered' ? 'CLUSTERED ' : ''}INDEX ${quoteIdentifier(index.name)} ON ${name} (${columns.join(', ')})${index.where ? ` WHERE ${index.where}` : ''};`,
    );
  }
  for (const key of t.foreignKeys)
    statements.push(
      `ALTER TABLE ${name} ADD CONSTRAINT ${quoteIdentifier(key.name)} FOREIGN KEY (${list(key.columns)})` +
        ` REFERENCES ${qualify({ database: null, schema: key.referencedSchema, name: key.referencedTable })} (${list(key.referencedColumns)})` +
        ` ON DELETE ${FK_ACTIONS[key.onDelete]} ON UPDATE ${FK_ACTIONS[key.onUpdate]};`,
    );
  for (const check of t.checks)
    statements.push(
      `ALTER TABLE ${name} ADD CONSTRAINT ${quoteIdentifier(check.name)} CHECK ${check.expression};`,
    );
  if (t.comment !== null) statements.push(description(t, null, t.comment));
  for (const column of t.columns)
    if (column.comment !== null) statements.push(description(t, column.name, column.comment));
  return statements.map((statement) => `${statement}\nGO\n`).join('\n');
}

/** A module's own text, from sys.sql_modules; null when it is encrypted, or the login lacks VIEW DEFINITION on it. */
export function moduleDdl(definition: string | null): string {
  if (definition === null)
    throw suiteError('QUERY_ERROR', "This object's definition can't be read.", {
      hint:
        'Either it was created WITH ENCRYPTION, so SQL Server keeps no readable text, ' +
        'or this login lacks the VIEW DEFINITION permission on it.',
    });
  return `${definition.trim()}\nGO\n`;
}
