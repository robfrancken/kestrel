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
  type TableStructure,
} from '@suite/contracts';

import { literal } from './literals';
import { checkFragment, qualify, quoteIdentifier, stringLiteral } from './quote';

// Dialect.structure for T-SQL (WP 5.3 plan §2.9). Each statement runs as its own batch. DDL is transactional, apart
// from database operations. Defaults are named constraints (`DF_<table>_<column>`), whose names the introspector
// keeps in `TableStructure.info`, so a changed or dropped column can drop its default first. Renames and comments are
// system procedures (`sp_rename`, `sp_*extendedproperty` with `MS_Description`).

export interface StructureResult {
  statements: string[];
  warnings: string[];
  transactional: boolean;
}

/** The `info` key under which the introspector keeps a column's default constraint name. */
export const DEFAULT_CONSTRAINT_INFO = (column: string): string => `Default constraint (${column})`;

const FK_ACTIONS: Record<FkAction, string> = {
  noAction: 'NO ACTION',
  // T-SQL has no RESTRICT; NO ACTION refuses the same changes.
  restrict: 'NO ACTION',
  cascade: 'CASCADE',
  setNull: 'SET NULL',
  setDefault: 'SET DEFAULT',
};

/**
 * The generic types the core and the conformance suite write, as T-SQL's (§2.9); any other type as written. T-SQL has no
 * boolean, and its `timestamp` is a rowversion, not a date and time.
 */
const GENERIC_TYPES: Record<string, string> = {
  boolean: 'bit',
  bool: 'bit',
  text: 'nvarchar(max)',
  integer: 'int',
  timestamp: 'datetime2',
  bytea: 'varbinary(max)',
  blob: 'varbinary(max)',
  uuid: 'uniqueidentifier',
  json: 'nvarchar(max)',
};
const sqlType = (dataType: string): string =>
  GENERIC_TYPES[dataType.trim().toLowerCase()] ?? checkFragment(dataType, 'type');

/** An object name of at most 128 characters, T-SQL's limit. */
const objectName = (text: string): string => text.slice(0, 128);
const columnList = (names: string[]) => `(${names.map(quoteIdentifier).join(', ')})`;
const named = (name: string | null) => (name === null ? '' : `CONSTRAINT ${quoteIdentifier(name)} `);
/** A default as SQL Server reports it (`((0))`, `(N'x')`), without its outer parentheses, for comparing. */
const bare = (text: string | null): string | null => {
  let sql = text?.trim() ?? null;
  while (sql !== null && /^\(.*\)$/s.test(sql)) sql = sql.slice(1, -1).trim();
  return sql;
};

const unsupported = (what: string, hint?: string) =>
  suiteError('UNSUPPORTED', `SQL Server can't ${what}.`, hint ? { hint } : {});

class Builder {
  readonly statements: string[] = [];
  readonly warnings: string[] = [];
  transactional = true;

  add(sql: string): void {
    this.statements.push(sql);
  }

  warn(warning: string): void {
    if (!this.warnings.includes(warning)) this.warnings.push(warning);
  }

  result(): StructureResult {
    return { statements: this.statements, warnings: this.warnings, transactional: this.transactional };
  }

  /** `EXEC [database].sys.<procedure> …`, in the ref's database when it names one. */
  exec(ref: Pick<ObjectRef, 'database'>, procedure: string, args: string[]): void {
    const owner = ref.database === null ? 'sys' : `${quoteIdentifier(ref.database)}.sys`;
    this.add(`EXEC ${owner}.${procedure} ${args.join(', ')}`);
  }

  /** `sp_rename` of a table's object (`[schema].[table]`, or a column or index as a third part). */
  rename(ref: ObjectRef, part: string | null, newName: string, type: 'OBJECT' | 'COLUMN' | 'INDEX'): void {
    const object = qualify({ database: null, schema: ref.schema, name: ref.name });
    const target = part === null ? object : `${object}.${quoteIdentifier(part)}`;
    this.exec(ref, 'sp_rename', [stringLiteral(target), stringLiteral(newName), `N'${type}'`]);
  }

  /** Adds, updates or drops a table's or a column's MS_Description, from the comment it has now. */
  comment(ref: ObjectRef, column: string | null, now: string | null, next: string | null): void {
    if ((now ?? null) === next) return;
    const procedure =
      next === null
        ? 'sp_dropextendedproperty'
        : now === null
          ? 'sp_addextendedproperty'
          : 'sp_updateextendedproperty';
    const args = [`@name = N'MS_Description'`];
    if (next !== null) args.push(`@value = ${stringLiteral(next)}`);
    args.push(
      `@level0type = N'SCHEMA'`,
      `@level0name = ${stringLiteral(ref.schema ?? 'dbo')}`,
      `@level1type = N'TABLE'`,
      `@level1name = ${stringLiteral(ref.name)}`,
    );
    if (column !== null) args.push(`@level2type = N'COLUMN'`, `@level2name = ${stringLiteral(column)}`);
    this.exec(ref, procedure, args);
  }

  defaultSql(value: DefaultValue): string | null {
    switch (value.kind) {
      case 'none':
        return null;
      case 'null':
        return 'NULL';
      case 'literal':
        return literal(value.value);
      case 'expression':
        return checkFragment(value.sql, 'default expression');
    }
  }

  /** `[c] type [COLLATE x] [IDENTITY(1,1)] NULL|NOT NULL [CONSTRAINT [DF_t_c] DEFAULT (…)]`. */
  columnSql(table: string, c: ColumnDefinition): string {
    let sql = `${quoteIdentifier(c.name)} ${sqlType(c.dataType)}`;
    if (c.collation !== null) sql += ` COLLATE ${checkFragment(c.collation, 'collation')}`;
    if (c.autoIncrement) sql += ' IDENTITY(1,1)';
    sql += c.nullable ? ' NULL' : ' NOT NULL';
    const defaultSql = c.autoIncrement ? null : this.defaultSql(c.default);
    if (defaultSql !== null)
      sql += ` CONSTRAINT ${quoteIdentifier(defaultName(table, c.name))} DEFAULT (${defaultSql})`;
    return sql;
  }

  foreignKeySql(fk: ForeignKeyDefinition, database: string | null): string {
    const target = qualify({ database, schema: fk.referencedSchema, name: fk.referencedTable });
    return (
      `${named(fk.name)}FOREIGN KEY ${columnList(fk.columns)} REFERENCES ${target} ${columnList(fk.referencedColumns)}` +
      ` ON DELETE ${FK_ACTIONS[fk.onDelete]} ON UPDATE ${FK_ACTIONS[fk.onUpdate]}`
    );
  }

  index(ref: ObjectRef, index: IndexDefinition): void {
    if (index.columns.length === 0) throw suiteError('INVALID_INPUT', 'An index needs at least one column.');
    const method = index.method?.toUpperCase();
    if (method !== undefined && method !== 'CLUSTERED' && method !== 'NONCLUSTERED')
      throw unsupported(`create a ${index.method} index`, 'Choose CLUSTERED or NONCLUSTERED.');
    const parts = index.columns.map((c) => {
      if (c.name === undefined) throw unsupported('index an expression', 'Index a computed column instead.');
      return `${quoteIdentifier(c.name)} ${c.order === 'desc' ? 'DESC' : 'ASC'}`;
    });
    const name = index.name ?? objectName(`IX_${ref.name}_${index.columns.map((c) => c.name).join('_')}`);
    const where = index.where ? ` WHERE ${checkFragment(index.where, 'index filter')}` : '';
    this.add(
      `CREATE ${index.unique ? 'UNIQUE ' : ''}${method ? `${method} ` : ''}INDEX ${quoteIdentifier(name)} ON ${qualify(ref)} (${parts.join(', ')})${where}`,
    );
  }
}

const defaultName = (table: string, column: string): string => objectName(`DF_${table}_${column}`);

/** The name of a column's default constraint, from the introspector's `info`. */
const defaultConstraint = (current: TableStructure | null, column: string): string | null =>
  current?.info[DEFAULT_CONSTRAINT_INFO(column)] ?? null;

function createTable(b: Builder, op: Extract<StructureOperation, { kind: 'createTable' }>): void {
  const t = op.table;
  const ref: ObjectRef = {
    connectionId: '',
    database: t.database,
    schema: t.schema,
    name: t.name,
    kind: 'table',
  };
  const lines = t.columns.map((c) => b.columnSql(t.name, c));
  if (t.primaryKey && t.primaryKey.length > 0)
    lines.push(
      `CONSTRAINT ${quoteIdentifier(objectName(`PK_${t.name}`))} PRIMARY KEY ${columnList(t.primaryKey)}`,
    );
  for (const u of t.uniques) lines.push(`${named(u.name)}UNIQUE ${columnList(u.columns)}`);
  for (const c of t.checks) lines.push(`${named(c.name)}CHECK (${checkFragment(c.expression, 'check')})`);
  for (const fk of t.foreignKeys) lines.push(b.foreignKeySql(fk, t.database));
  b.add(`CREATE TABLE ${qualify(ref)} (\n    ${lines.join(',\n    ')}\n)`);
  for (const index of t.indexes) b.index(ref, index);
  b.comment(ref, null, null, t.comment);
  for (const c of t.columns) b.comment(ref, c.name, null, c.comment);
  for (const [key] of Object.entries(t.options)) b.warn(`The table option ${key} isn't used for SQL Server.`);
}

function alterColumn(
  b: Builder,
  ref: ObjectRef,
  name: string,
  next: ColumnDefinition,
  current: TableStructure | null,
): void {
  const table = qualify(ref);
  const col = quoteIdentifier(name);
  const was: ColumnDef | undefined = current?.columns.find((c) => c.name === name);
  if (next.autoIncrement && !(was?.autoIncrement ?? false))
    throw unsupported(
      'make an existing column an identity',
      'Add a new identity column and copy the values across.',
    );
  const typeChanged =
    !was ||
    was.dataType.toLowerCase() !== sqlType(next.dataType).toLowerCase() ||
    (was.collation ?? null) !== next.collation ||
    was.nullable !== next.nullable;
  const defaultSql = next.autoIncrement ? null : b.defaultSql(next.default);
  const defaultChanged = !was || bare(was.default) !== bare(defaultSql);
  // A default constraint blocks a change of type (error 5074): it goes first and comes back after.
  const old = defaultConstraint(current, name);
  const dropDefault = old !== null && (defaultChanged || typeChanged);
  if (dropDefault) b.add(`ALTER TABLE ${table} DROP CONSTRAINT ${quoteIdentifier(old)}`);
  if (typeChanged) {
    // Leaving out NULL or NOT NULL would make the column nullable, so it is always restated.
    const collate = next.collation === null ? '' : ` COLLATE ${checkFragment(next.collation, 'collation')}`;
    b.add(
      `ALTER TABLE ${table} ALTER COLUMN ${col} ${sqlType(next.dataType)}${collate} ${next.nullable ? 'NULL' : 'NOT NULL'}`,
    );
  }
  if (defaultChanged && old === null && was?.default)
    b.warn(`The default of ${col} has no constraint name to drop: it stays.`);
  else if ((defaultChanged || dropDefault) && defaultSql !== null)
    b.add(
      `ALTER TABLE ${table} ADD CONSTRAINT ${quoteIdentifier(defaultName(ref.name, next.name))} DEFAULT (${defaultSql}) FOR ${col}`,
    );
  b.comment(ref, name, was?.comment ?? null, next.comment);
  if (next.name !== name) b.rename(ref, name, next.name, 'COLUMN');
}

function alterTable(
  b: Builder,
  ref: ObjectRef,
  changes: TableChange[],
  current: TableStructure | null,
): void {
  const table = qualify(ref);
  const alter = (sql: string) => b.add(`ALTER TABLE ${table} ${sql}`);
  for (const change of changes) {
    switch (change.kind) {
      case 'addColumn':
        alter(`ADD ${b.columnSql(ref.name, change.column)}`);
        b.comment(ref, change.column.name, null, change.column.comment);
        if (change.after !== undefined)
          b.warn(
            `SQL Server adds ${quoteIdentifier(change.column.name)} as the last column; it can't place it.`,
          );
        break;
      case 'alterColumn':
        alterColumn(b, ref, change.name, change.column, current);
        break;
      case 'dropColumn': {
        const old = defaultConstraint(current, change.name);
        if (old !== null) alter(`DROP CONSTRAINT ${quoteIdentifier(old)}`);
        alter(`DROP COLUMN ${quoteIdentifier(change.name)}`);
        break;
      }
      case 'renameColumn':
        b.rename(ref, change.name, change.newName, 'COLUMN');
        break;
      case 'addIndex':
        b.index(ref, change.index);
        break;
      case 'dropIndex':
        b.add(`DROP INDEX ${quoteIdentifier(change.name)} ON ${table}`);
        break;
      case 'addForeignKey':
        alter(`ADD ${b.foreignKeySql(change.foreignKey, ref.database)}`);
        break;
      case 'addCheck':
        alter(`ADD ${named(change.name)}CHECK (${checkFragment(change.expression, 'check')})`);
        break;
      case 'addUnique':
        alter(`ADD ${named(change.name)}UNIQUE ${columnList(change.columns)}`);
        break;
      case 'dropForeignKey':
      case 'dropCheck':
      case 'dropUnique':
        alter(`DROP CONSTRAINT ${quoteIdentifier(change.name)}`);
        break;
      case 'setPrimaryKey': {
        // A primary key's constraint has its index's name.
        const old = current?.indexes.find((index) => index.primary)?.name;
        if (old !== undefined) alter(`DROP CONSTRAINT ${quoteIdentifier(old)}`);
        if (change.columns !== null && change.columns.length > 0)
          alter(
            `ADD CONSTRAINT ${quoteIdentifier(objectName(`PK_${ref.name}`))} PRIMARY KEY ${columnList(change.columns)}`,
          );
        break;
      }
      case 'setComment':
        b.comment(ref, null, current?.comment ?? null, change.comment);
        break;
    }
  }
}

/** The keyword DROP takes for an object kind. */
const DROP_KEYWORDS: Partial<Record<ObjectRef['kind'], string>> = {
  table: 'TABLE',
  view: 'VIEW',
  procedure: 'PROCEDURE',
  function: 'FUNCTION',
  trigger: 'TRIGGER',
  sequence: 'SEQUENCE',
  type: 'TYPE',
};

function dropObject(b: Builder, ref: ObjectRef, cascade: boolean): void {
  if (cascade) b.warn("SQL Server's DROP removes no dependent objects: drop those first.");
  if (ref.kind === 'schema') return b.add(`DROP SCHEMA ${quoteIdentifier(ref.name)}`);
  if (ref.kind === 'database') {
    b.transactional = false;
    return b.add(`DROP DATABASE ${quoteIdentifier(ref.name)}`);
  }
  const keyword = DROP_KEYWORDS[ref.kind];
  if (keyword === undefined) throw unsupported(`drop objects of kind ${ref.kind} here`);
  b.add(`DROP ${keyword} ${qualify(ref)}`);
}

function renameObject(b: Builder, ref: ObjectRef, newName: string): void {
  if (ref.kind === 'database') {
    b.transactional = false;
    return b.add(`ALTER DATABASE ${quoteIdentifier(ref.name)} MODIFY NAME = ${quoteIdentifier(newName)}`);
  }
  if (ref.kind === 'schema')
    throw unsupported('rename a schema', 'Create the new schema and transfer its objects.');
  if (ref.kind === 'index') throw unsupported('rename an index from here', 'Rename it from its table.');
  b.rename(ref, null, newName, 'OBJECT');
}

export function structureSql(op: StructureOperation, current: TableStructure | null): StructureResult {
  const b = new Builder();
  switch (op.kind) {
    case 'createTable':
      createTable(b, op);
      break;
    case 'alterTable':
      alterTable(b, op.ref, op.changes, current);
      break;
    case 'dropObject':
      dropObject(b, op.ref, op.cascade);
      break;
    case 'truncateTable':
      if (op.cascade)
        throw unsupported(
          'truncate with CASCADE',
          'Delete the referencing rows first, or DELETE the rows instead.',
        );
      if (!op.restartIdentity) b.warn('TRUNCATE TABLE always restarts the identity on SQL Server.');
      b.add(`TRUNCATE TABLE ${qualify(op.ref)}`);
      break;
    case 'renameObject':
      renameObject(b, op.ref, op.newName);
      break;
    case 'createSchema':
      // CREATE SCHEMA takes no database: it runs on a session in the database (the core switches to it).
      b.add(`CREATE SCHEMA ${quoteIdentifier(op.name)}`);
      break;
    case 'createDatabase':
      b.transactional = false;
      b.add(`CREATE DATABASE ${quoteIdentifier(op.name)}`);
      for (const [key] of Object.entries(op.options))
        b.warn(`The database option ${key} isn't used for SQL Server.`);
      break;
  }
  return b.result();
}
