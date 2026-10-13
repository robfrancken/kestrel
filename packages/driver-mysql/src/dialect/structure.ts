import {
  suiteError,
  type ColumnDef,
  type ColumnDefinition,
  type DefaultValue,
  type FkAction,
  type ForeignKeyDefinition,
  type IndexDefinition,
  type ObjectRef,
  type StructureOperation,
  type TableChange,
  type TableDefinition,
  type TableStructure,
} from '@suite/contracts';

import type { Flavor } from '../flavor';
import { quoteIdentifier as q, qualify } from './quote';

// Structure changes (WP 1.2 item 10). One table's changes become one ALTER TABLE, except that a change using a
// column an earlier clause added, renamed or dropped starts a new statement (MySQL resolves every clause against
// the table as it was). MySQL and MariaDB commit each DDL statement on its own, so nothing here is transactional.

export const DDL_WARNING = 'MySQL commits each schema change immediately';

export interface StructureContext {
  flavor: Flavor;
  version: number | null;
  /** A string literal for the session's sql_mode. */
  str: (value: string) => string;
  /** Any literal, for literal defaults. */
  lit: (value: Extract<DefaultValue, { kind: 'literal' }>['value']) => string;
}

const FK_SQL: Record<FkAction, string> = {
  noAction: 'NO ACTION',
  restrict: 'RESTRICT',
  cascade: 'CASCADE',
  setNull: 'SET NULL',
  setDefault: 'SET DEFAULT',
};

/** RENAME COLUMN: MySQL 8.0, MariaDB 10.5. An unknown version is taken to be current. */
const hasRenameColumn = (ctx: StructureContext): boolean =>
  ctx.version === null || ctx.version >= (ctx.flavor === 'mariadb' ? 100500 : 80000);

/** Text a DEFAULT can take bare: numbers, strings, bit and hex literals, NULL, CURRENT_TIMESTAMP[(n)]. */
const BARE_DEFAULT =
  /^(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|'(?:[^'\\]|''|\\.)*'|[bx]'[0-9a-f]*'|0x[0-9a-f]+|NULL|TRUE|FALSE|CURRENT_TIMESTAMP(?:\(\d*\))?)$/i;

const NAME = /^[A-Za-z0-9_]+$/;
const plainName = (what: string, value: string): string => {
  if (!NAME.test(value))
    throw suiteError('INVALID_INPUT', `${what} must be a plain name, not '${value.slice(0, 40)}'.`);
  return value;
};

function expressionDefault(sql: string): string {
  const text = sql.trim();
  return BARE_DEFAULT.test(text) ? text : `(${text})`;
}

function defaultClause(value: DefaultValue, ctx: StructureContext): string {
  switch (value.kind) {
    case 'none':
      return '';
    case 'null':
      return ' DEFAULT NULL';
    case 'literal':
      return ` DEFAULT ${ctx.lit(value.value)}`;
    case 'expression':
      return ` DEFAULT ${expressionDefault(value.sql)}`;
  }
}

/** `name` type [COLLATE c] NULL|NOT NULL [DEFAULT …] [AUTO_INCREMENT] [COMMENT '…']. */
function columnSql(column: ColumnDefinition, ctx: StructureContext): string {
  const type = column.dataType.trim();
  if (type === '' || /[;]/.test(type)) throw suiteError('INVALID_INPUT', `'${type}' is not a column type.`);
  let sql = `${q(column.name)} ${type}`;
  if (column.collation) sql += ` COLLATE ${plainName('A collation', column.collation)}`;
  sql += column.nullable ? ' NULL' : ' NOT NULL';
  sql += defaultClause(column.default, ctx);
  if (column.autoIncrement) sql += ' AUTO_INCREMENT';
  if (column.comment) sql += ` COMMENT ${ctx.str(column.comment)}`;
  return sql;
}

/** The definition of an introspected column, for CHANGE COLUMN on servers without RENAME COLUMN. */
function definitionOf(column: ColumnDef): ColumnDefinition {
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

/** A prefix part such as `name`(10) is written as is; any other expression goes in parentheses. */
const PREFIX_PART = /^`(?:[^`]|``)+`\(\d+\)$/;

function indexColumns(index: IndexDefinition): string {
  if (index.columns.length === 0) throw suiteError('INVALID_INPUT', 'An index needs at least one column.');
  return index.columns
    .map((c) => {
      const order = c.order === 'desc' ? ' DESC' : c.order === 'asc' ? ' ASC' : '';
      if (c.expression) {
        const expression = c.expression.trim();
        return `${PREFIX_PART.test(expression) ? expression : `(${expression})`}${order}`;
      }
      if (!c.name) throw suiteError('INVALID_INPUT', 'An index column needs a name or an expression.');
      return `${q(c.name)}${order}`;
    })
    .join(', ');
}

function indexKind(index: IndexDefinition): { keyword: string; using: string } {
  if (index.where) throw suiteError('UNSUPPORTED', 'MySQL has no partial indexes.');
  const method = index.method?.toUpperCase() ?? null;
  if (method === 'FULLTEXT' || method === 'SPATIAL') return { keyword: method, using: '' };
  if (method !== null && method !== 'BTREE' && method !== 'HASH')
    throw suiteError('INVALID_INPUT', `MySQL has no ${method} indexes.`);
  return { keyword: index.unique ? 'UNIQUE' : '', using: method ? ` USING ${method}` : '' };
}

const named = (name: string | null): string => (name ? ` ${q(name)}` : '');
const cols = (names: string[]): string => names.map(q).join(', ');

function foreignKeySql(fk: ForeignKeyDefinition, database: string | null): string {
  const target = qualify({ database: fk.referencedSchema ?? database, name: fk.referencedTable });
  return (
    `FOREIGN KEY (${cols(fk.columns)}) REFERENCES ${target} (${cols(fk.referencedColumns)}) ` +
    `ON DELETE ${FK_SQL[fk.onDelete]} ON UPDATE ${FK_SQL[fk.onUpdate]}`
  );
}

const TABLE_OPTIONS: Record<string, string> = {
  engine: 'ENGINE',
  'default charset': 'DEFAULT CHARSET',
  charset: 'DEFAULT CHARSET',
  'character set': 'DEFAULT CHARSET',
  collate: 'COLLATE',
  collation: 'COLLATE',
  row_format: 'ROW_FORMAT',
  'row format': 'ROW_FORMAT',
};

function tableOptions(options: Record<string, string>): string {
  return Object.entries(options)
    .map(([key, value]) => {
      const option = TABLE_OPTIONS[key.trim().toLowerCase()];
      if (!option) throw suiteError('INVALID_INPUT', `'${key}' is not a table option this editor writes.`);
      return ` ${option}=${plainName(option, value)}`;
    })
    .join('');
}

function createTable(table: TableDefinition, ctx: StructureContext): string {
  if (table.columns.length === 0) throw suiteError('INVALID_INPUT', 'A table needs at least one column.');
  const lines = table.columns.map((c) => columnSql(c, ctx));
  if (table.primaryKey?.length) lines.push(`PRIMARY KEY (${cols(table.primaryKey)})`);
  for (const u of table.uniques) lines.push(`UNIQUE KEY${named(u.name)} (${cols(u.columns)})`);
  for (const index of table.indexes) {
    const { keyword, using } = indexKind(index);
    lines.push(`${keyword ? `${keyword} ` : ''}KEY${named(index.name)} (${indexColumns(index)})${using}`);
  }
  for (const fk of table.foreignKeys)
    lines.push(`${fk.name ? `CONSTRAINT ${q(fk.name)} ` : ''}${foreignKeySql(fk, table.database)}`);
  for (const check of table.checks)
    lines.push(`${check.name ? `CONSTRAINT ${q(check.name)} ` : ''}CHECK (${check.expression})`);
  const comment = table.comment ? ` COMMENT=${ctx.str(table.comment)}` : '';
  return `CREATE TABLE ${qualify(table)} (\n  ${lines.join(',\n  ')}\n)${tableOptions(table.options)}${comment}`;
}

/** The ALTER TABLE clause of one change, and the column names it uses and the ones it changes. */
function alterClause(
  change: TableChange,
  current: TableStructure | null,
  database: string | null,
  ctx: StructureContext,
): { sql: string; uses: string[]; changes: string[] } {
  switch (change.kind) {
    case 'addColumn': {
      const position =
        change.after === undefined ? '' : change.after === null ? ' FIRST' : ` AFTER ${q(change.after)}`;
      return {
        sql: `ADD COLUMN ${columnSql(change.column, ctx)}${position}`,
        uses: change.after ? [change.after] : [],
        changes: [change.column.name],
      };
    }
    case 'alterColumn': {
      const renamed = change.column.name !== change.name;
      return {
        sql: renamed
          ? `CHANGE COLUMN ${q(change.name)} ${columnSql(change.column, ctx)}`
          : `MODIFY COLUMN ${columnSql(change.column, ctx)}`,
        uses: [change.name],
        changes: renamed ? [change.name, change.column.name] : [change.name],
      };
    }
    case 'dropColumn':
      return { sql: `DROP COLUMN ${q(change.name)}`, uses: [change.name], changes: [change.name] };
    case 'renameColumn': {
      const touched = { uses: [change.name], changes: [change.name, change.newName] };
      if (hasRenameColumn(ctx))
        return { sql: `RENAME COLUMN ${q(change.name)} TO ${q(change.newName)}`, ...touched };
      const column = current?.columns.find((c) => c.name === change.name);
      if (!column)
        throw suiteError(
          'INVALID_INPUT',
          `This server renames columns with CHANGE, which needs ${change.name}'s definition.`,
        );
      return {
        sql: `CHANGE COLUMN ${q(change.name)} ${columnSql({ ...definitionOf(column), name: change.newName }, ctx)}`,
        ...touched,
      };
    }
    case 'addIndex': {
      const { keyword, using } = indexKind(change.index);
      return {
        sql: `ADD ${keyword ? `${keyword} ` : ''}INDEX${named(change.index.name)} (${indexColumns(change.index)})${using}`,
        uses: change.index.columns.flatMap((c) => (c.name ? [c.name] : [])),
        changes: [],
      };
    }
    case 'dropIndex':
      return { sql: `DROP INDEX ${q(change.name)}`, uses: [], changes: [] };
    case 'addForeignKey': {
      const fk = change.foreignKey;
      return {
        sql: `ADD ${fk.name ? `CONSTRAINT ${q(fk.name)} ` : ''}${foreignKeySql(fk, database)}`,
        uses: fk.columns,
        changes: [],
      };
    }
    case 'dropForeignKey':
      return { sql: `DROP FOREIGN KEY ${q(change.name)}`, uses: [], changes: [] };
    case 'addCheck':
      // The expression may name any column, so it can't share a statement with column changes.
      return {
        sql: `ADD ${change.name ? `CONSTRAINT ${q(change.name)} ` : ''}CHECK (${change.expression})`,
        uses: ['*'],
        changes: [],
      };
    case 'dropCheck':
      return {
        sql: `${ctx.flavor === 'mariadb' ? 'DROP CONSTRAINT' : 'DROP CHECK'} ${q(change.name)}`,
        uses: [],
        changes: [],
      };
    case 'addUnique':
      return {
        sql: `ADD UNIQUE KEY${named(change.name)} (${cols(change.columns)})`,
        uses: change.columns,
        changes: [],
      };
    case 'dropUnique':
      return { sql: `DROP INDEX ${q(change.name)}`, uses: [], changes: [] };
    case 'setPrimaryKey': {
      const drop = change.columns === null || (current?.primaryKey ?? null) !== null;
      const parts = [
        ...(drop ? ['DROP PRIMARY KEY'] : []),
        ...(change.columns ? [`ADD PRIMARY KEY (${cols(change.columns)})`] : []),
      ];
      return { sql: parts.join(', '), uses: change.columns ?? [], changes: [] };
    }
    case 'setComment':
      return { sql: `COMMENT = ${ctx.str(change.comment ?? '')}`, uses: [], changes: [] };
  }
}

function alterTable(
  ref: ObjectRef,
  changes: TableChange[],
  current: TableStructure | null,
  ctx: StructureContext,
): string[] {
  const statements: string[] = [];
  let clauses: string[] = [];
  let changed = new Set<string>();
  const flush = () => {
    if (clauses.length) statements.push(`ALTER TABLE ${qualify(ref)} ${clauses.join(', ')}`);
    clauses = [];
    changed = new Set();
  };
  for (const change of changes) {
    const clause = alterClause(change, current, ref.database, ctx);
    if (clause.sql === '') continue;
    const conflicts = clause.uses.some((name) => (name === '*' ? changed.size > 0 : changed.has(name)));
    if (conflicts) flush();
    clauses.push(clause.sql);
    for (const name of clause.changes) changed.add(name);
  }
  flush();
  return statements;
}

const DROP_KEYWORDS: Partial<Record<ObjectRef['kind'], string>> = {
  table: 'TABLE',
  view: 'VIEW',
  function: 'FUNCTION',
  procedure: 'PROCEDURE',
  trigger: 'TRIGGER',
};

const DATABASE_OPTIONS: Record<string, string> = {
  charset: 'CHARACTER SET',
  'character set': 'CHARACTER SET',
  'default charset': 'CHARACTER SET',
  collate: 'COLLATE',
  collation: 'COLLATE',
};

export function structureSql(
  op: StructureOperation,
  current: TableStructure | null,
  ctx: StructureContext,
): { statements: string[]; warnings: string[]; transactional: boolean } {
  const warnings = [DDL_WARNING];
  const done = (statements: string[]) => ({ statements, warnings, transactional: false });
  switch (op.kind) {
    case 'createTable':
      return done([createTable(op.table, ctx)]);
    case 'alterTable':
      return done(alterTable(op.ref, op.changes, current, ctx));
    case 'dropObject': {
      if (op.cascade) warnings.push('MySQL ignores CASCADE: drop the referencing objects first.');
      if (op.ref.kind === 'database') return done([`DROP DATABASE ${q(op.ref.name)}`]);
      if (op.ref.kind === 'sequence' && ctx.flavor === 'mariadb')
        return done([`DROP SEQUENCE ${qualify(op.ref)}`]);
      const keyword = DROP_KEYWORDS[op.ref.kind];
      if (!keyword) throw suiteError('UNSUPPORTED', `Dropping a ${op.ref.kind} isn't supported on MySQL.`);
      return done([`DROP ${keyword} ${qualify(op.ref)}`]);
    }
    case 'truncateTable':
      // TRUNCATE always restarts AUTO_INCREMENT, and fails when foreign keys point at the table.
      if (op.cascade) warnings.push('MySQL ignores CASCADE: drop the referencing objects first.');
      return done([`TRUNCATE TABLE ${qualify(op.ref)}`]);
    case 'renameObject':
      if (op.ref.kind !== 'table' && op.ref.kind !== 'view')
        throw suiteError('UNSUPPORTED', `Renaming a ${op.ref.kind} isn't supported on MySQL.`);
      return done([
        `RENAME TABLE ${qualify(op.ref)} TO ${qualify({ database: op.ref.database, name: op.newName })}`,
      ]);
    case 'createSchema':
      throw suiteError('UNSUPPORTED', 'MySQL has no schemas; create a database instead.');
    case 'createDatabase': {
      const options = Object.entries(op.options)
        .map(([key, value]) => {
          const option = DATABASE_OPTIONS[key.trim().toLowerCase()];
          if (!option)
            throw suiteError('INVALID_INPUT', `'${key}' is not a database option this editor writes.`);
          return ` ${option} ${plainName(option, value)}`;
        })
        .join('');
      return done([`CREATE DATABASE ${q(op.name)}${options}`]);
    }
  }
}
