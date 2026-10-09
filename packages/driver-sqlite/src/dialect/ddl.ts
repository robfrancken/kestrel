import type {
  ColumnDefinition,
  DefaultValue,
  FkAction,
  ForeignKeyDefinition,
  IndexDefinition,
} from '@suite/contracts';

import { encodeComment } from '../introspect/table-sql';
import { literal } from './literals';
import { quoteIdentifier } from './quote';

// CREATE TABLE and CREATE INDEX text (WP 1.3 item 8), shared by createTable and the table rebuild. Comments go
// where the introspector reads them back: the table's right after `(`, a column's at the end of its definition.

/** What the dialect needs to write a table; the rebuild fills it from the introspected structure. */
export interface TableModel {
  name: string;
  columns: ModelColumn[];
  primaryKey: string[] | null;
  foreignKeys: ForeignKeyDefinition[];
  checks: { name: string | null; expression: string }[];
  uniques: { name: string | null; columns: string[] }[];
  indexes: IndexDefinition[];
  comment: string | null;
  withoutRowid: boolean;
  strict: boolean;
  /** Whether the rowid alias is written AUTOINCREMENT (ids never reused); only kept from an existing table. */
  autoincrement?: boolean;
}

export interface ModelColumn extends ColumnDefinition {
  generated: { expression: string; stored: boolean } | null;
}

const ACTIONS: Record<FkAction, string> = {
  noAction: 'NO ACTION',
  restrict: 'RESTRICT',
  cascade: 'CASCADE',
  setNull: 'SET NULL',
  setDefault: 'SET DEFAULT',
};

/** Defaults SQLite accepts without parentheses (and in ALTER TABLE ADD COLUMN, except the CURRENT_ ones). */
const PLAIN_DEFAULT =
  /^(?:[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|'(?:[^']|'')*'|X'[0-9a-f]*'|NULL|TRUE|FALSE|CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)$/i;

export function defaultSql(value: DefaultValue): string | null {
  switch (value.kind) {
    case 'none':
      return null;
    case 'null':
      return 'NULL';
    case 'literal':
      return literal(value.value);
    case 'expression': {
      const sql = value.sql.trim();
      return PLAIN_DEFAULT.test(sql) ? sql : `(${sql})`;
    }
  }
}

/** Whether ALTER TABLE ADD COLUMN can take this default: constants only, no CURRENT_… (sqlite.org/lang_altertable). */
export const constantDefault = (value: DefaultValue): boolean => {
  const sql = defaultSql(value);
  return sql === null || (PLAIN_DEFAULT.test(sql) && !/^CURRENT_/i.test(sql));
};

/** The names the introspector makes up for unnamed constraints, which are written back unnamed. */
const madeUp = (table: string, name: string | null): boolean =>
  name === null ||
  name.startsWith('sqlite_autoindex_') ||
  new RegExp(`^${table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_(?:check|fk)_\\d+$`).test(name);

const named = (table: string, name: string | null): string =>
  madeUp(table, name) || name === null ? '' : `CONSTRAINT ${quoteIdentifier(name)} `;

export function columnSql(column: ModelColumn, inlinePrimaryKey: boolean, autoincrement = false): string {
  const parts = [quoteIdentifier(column.name)];
  if (column.dataType.trim() !== '') parts.push(column.dataType.trim());
  if (!column.nullable) parts.push('NOT NULL');
  if (inlinePrimaryKey) parts.push(autoincrement ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY');
  const dflt = column.generated ? null : defaultSql(column.default);
  if (dflt !== null) parts.push(`DEFAULT ${dflt}`);
  if (column.generated)
    parts.push(
      `GENERATED ALWAYS AS (${column.generated.expression}) ${column.generated.stored ? 'STORED' : 'VIRTUAL'}`,
    );
  if (column.collation) parts.push(`COLLATE ${quoteIdentifier(column.collation)}`);
  if (column.comment !== null) parts.push(encodeComment(column.comment));
  return parts.join(' ');
}

function foreignKeySql(table: string, fk: ForeignKeyDefinition): string {
  const actions =
    (fk.onUpdate === 'noAction' ? '' : ` ON UPDATE ${ACTIONS[fk.onUpdate]}`) +
    (fk.onDelete === 'noAction' ? '' : ` ON DELETE ${ACTIONS[fk.onDelete]}`);
  return (
    `${named(table, fk.name)}FOREIGN KEY (${fk.columns.map(quoteIdentifier).join(', ')}) ` +
    `REFERENCES ${quoteIdentifier(fk.referencedTable)} (${fk.referencedColumns.map(quoteIdentifier).join(', ')})${actions}`
  );
}

/** CREATE TABLE for `model`, named `as` (the rebuild's `new_<table>`), with constraint names judged by `model.name`. */
export function createTableSql(model: TableModel, as = model.name): string {
  const pk = model.primaryKey ?? [];
  const inline =
    pk.length === 1 && model.columns.some((c) => c.name === pk[0] && c.autoIncrement) ? pk[0] : null;
  const items = model.columns.map((column) =>
    columnSql(column, column.name === inline, model.autoincrement === true),
  );
  if (pk.length > 0 && inline === null) items.push(`PRIMARY KEY (${pk.map(quoteIdentifier).join(', ')})`);
  for (const unique of model.uniques)
    items.push(`${named(model.name, unique.name)}UNIQUE (${unique.columns.map(quoteIdentifier).join(', ')})`);
  for (const check of model.checks) items.push(`${named(model.name, check.name)}CHECK (${check.expression})`);
  for (const fk of model.foreignKeys) items.push(foreignKeySql(model.name, fk));
  const head = `CREATE TABLE ${quoteIdentifier(as)} (${model.comment === null ? '' : ` ${encodeComment(model.comment)}`}`;
  // A column's comment ends its line, so the comma that follows goes after it.
  const body = items.map((item, i) => `  ${item}${i < items.length - 1 ? ',' : ''}`).join('\n');
  const options = [model.withoutRowid ? 'WITHOUT ROWID' : null, model.strict ? 'STRICT' : null].filter(
    Boolean,
  );
  return `${head}\n${body}\n)${options.length > 0 ? ` ${options.join(', ')}` : ''}`;
}

export const indexName = (table: string, index: IndexDefinition): string =>
  index.name ?? `${table}_${index.columns.map((c) => c.name ?? 'expr').join('_')}_idx`;

export function createIndexSql(table: string, index: IndexDefinition): string {
  const columns = index.columns
    .map(
      (c) =>
        `${c.name !== undefined ? quoteIdentifier(c.name) : (c.expression ?? '')}${c.order === 'desc' ? ' DESC' : ''}`,
    )
    .join(', ');
  const where = index.where ? ` WHERE ${index.where}` : '';
  return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdentifier(indexName(table, index))} ON ${quoteIdentifier(table)} (${columns})${where}`;
}
