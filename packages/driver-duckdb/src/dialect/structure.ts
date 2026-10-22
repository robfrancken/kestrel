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

// Dialect.structure for DuckDB (WP 5.4 plan §2.9). DuckDB's DDL is transactional. On an existing table it can add,
// change, rename and drop columns, add a primary key to a table without one, add and drop indexes and set comments,
// but it can't add or drop a constraint: those are refused before anything runs. An explicit index blocks every
// change to its table but adding a column or setting a default, which the result warns about.

export interface StructureResult {
  statements: string[];
  warnings: string[];
  transactional: boolean;
}

const INDEX_BLOCKS =
  "DuckDB can't change a table that has an index, apart from adding a column or setting a default. Drop the index first.";

/** UNSUPPORTED for a change DuckDB can't make to an existing table. */
const onExistingTable = (what: string) =>
  suiteError('UNSUPPORTED', `DuckDB can't ${what} on an existing table.`, {
    hint: 'Create a new table with it and copy the rows across.',
  });

/** The foreign key actions DuckDB takes; it refuses CASCADE, SET NULL and SET DEFAULT. */
const FK_ACTIONS: Partial<Record<FkAction, string>> = { noAction: 'NO ACTION', restrict: 'RESTRICT' };
const FK_ACTION_NAMES: Record<FkAction, string> = {
  noAction: 'NO ACTION',
  restrict: 'RESTRICT',
  cascade: 'CASCADE',
  setNull: 'SET NULL',
  setDefault: 'SET DEFAULT',
};

const columnList = (names: string[]) => `(${names.map(quoteIdentifier).join(', ')})`;
const named = (name: string | null) => (name === null ? '' : `CONSTRAINT ${quoteIdentifier(name)} `);

class Builder {
  readonly statements: string[] = [];
  readonly warnings: string[] = [];

  add(sql: string): void {
    this.statements.push(sql);
  }

  warn(warning: string): void {
    if (!this.warnings.includes(warning)) this.warnings.push(warning);
  }

  result(): StructureResult {
    return { statements: this.statements, warnings: this.warnings, transactional: true };
  }

  comment(target: string, comment: string | null): void {
    this.add(`COMMENT ON ${target} IS ${comment === null ? 'NULL' : stringLiteral(comment)}`);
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

  /**
   * DuckDB has no identity columns: an auto-increment column takes its default from a sequence of its own, created
   * first. nextval() reads the sequence's name from a string, which can't hold a `"`, so the name is kept plain.
   */
  sequenceDefault(table: Pick<ObjectRef, 'schema' | 'name'>, column: string): string {
    const name = `${table.name}_${column}_seq`.replace(/[^A-Za-z0-9_]/g, '_');
    if (table.schema?.includes('"'))
      throw suiteError(
        'INVALID_INPUT',
        'An auto-increment column needs a schema name without a double quote.',
      );
    const sequence = qualify({ schema: table.schema, name });
    this.add(`CREATE SEQUENCE ${sequence}`);
    return `nextval(${stringLiteral(sequence)})`;
  }

  columnSql(table: Pick<ObjectRef, 'schema' | 'name'>, c: ColumnDefinition, withNotNull = true): string {
    let sql = `${quoteIdentifier(c.name)} ${checkFragment(c.dataType, 'type')}`;
    if (c.collation !== null) sql += ` COLLATE ${quoteIdentifier(c.collation)}`;
    const defaultSql = c.autoIncrement ? this.sequenceDefault(table, c.name) : this.defaultSql(c.default);
    if (defaultSql !== null) sql += ` DEFAULT ${defaultSql}`;
    if (!c.nullable && withNotNull) sql += ' NOT NULL';
    return sql;
  }

  foreignKeySql(fk: ForeignKeyDefinition): string {
    const target = qualify({ schema: fk.referencedSchema, name: fk.referencedTable });
    let sql = `${named(fk.name)}FOREIGN KEY ${columnList(fk.columns)} REFERENCES ${target} ${columnList(fk.referencedColumns)}`;
    for (const [clause, action] of [
      ['ON UPDATE', fk.onUpdate],
      ['ON DELETE', fk.onDelete],
    ] as const) {
      const supported = FK_ACTIONS[action];
      if (supported !== undefined) sql += ` ${clause} ${supported}`;
      else
        this.warn(
          `DuckDB has no ${clause} ${FK_ACTION_NAMES[action]}: the foreign key on ${columnList(fk.columns)} is written without it.`,
        );
    }
    return sql;
  }

  index(table: Pick<ObjectRef, 'schema' | 'name'>, index: IndexDefinition): void {
    if (index.columns.length === 0) throw suiteError('INVALID_INPUT', 'An index needs at least one column.');
    if (index.where) throw suiteError('UNSUPPORTED', 'DuckDB has no partial indexes.');
    if (index.method !== undefined && index.method.toLowerCase() !== 'art')
      throw suiteError('UNSUPPORTED', `DuckDB has no ${index.method} indexes, only ART.`);
    const parts = index.columns.map((c) => {
      const order = c.order === 'desc' ? ' DESC' : '';
      if (c.name !== undefined) return quoteIdentifier(c.name) + order;
      if (c.expression !== undefined) return `(${checkFragment(c.expression, 'index expression')})${order}`;
      throw suiteError('INVALID_INPUT', 'An index column needs a name or an expression.');
    });
    const name =
      index.name ??
      `${table.name}_${index.columns
        .map((c) => c.name ?? /[A-Za-z_][A-Za-z0-9_]*/.exec(c.expression ?? '')?.[0] ?? 'expr')
        .join('_')}_idx`;
    // An index lives in its table's schema; CREATE INDEX takes it unqualified.
    this.add(
      `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdentifier(name)} ON ${qualify(table)} (${parts.join(', ')})`,
    );
  }
}

function createTable(b: Builder, op: Extract<StructureOperation, { kind: 'createTable' }>): void {
  const t = op.table;
  const name = qualify(t);
  const lines = t.columns.map((c) => b.columnSql(t, c));
  if (t.primaryKey && t.primaryKey.length > 0) lines.push(`PRIMARY KEY ${columnList(t.primaryKey)}`);
  for (const u of t.uniques) lines.push(`${named(u.name)}UNIQUE ${columnList(u.columns)}`);
  for (const c of t.checks) lines.push(`${named(c.name)}CHECK (${checkFragment(c.expression, 'check')})`);
  for (const fk of t.foreignKeys) lines.push(b.foreignKeySql(fk));
  b.add(`CREATE TABLE ${name} (\n    ${lines.join(',\n    ')}\n)`);
  for (const index of t.indexes) b.index(t, index);
  if (t.comment !== null) b.comment(`TABLE ${name}`, t.comment);
  for (const c of t.columns)
    if (c.comment !== null) b.comment(`COLUMN ${name}.${quoteIdentifier(c.name)}`, c.comment);
}

/** Whether a change needs DuckDB to rewrite the table, which an explicit index forbids. */
function rewritesTable(change: TableChange, current: TableStructure | null): boolean {
  switch (change.kind) {
    case 'dropColumn':
    case 'renameColumn':
    case 'setPrimaryKey':
      return true;
    case 'alterColumn': {
      const was = current?.columns.find((c) => c.name === change.name);
      const next = change.column;
      return (
        !was ||
        was.dataType.toLowerCase() !== next.dataType.toLowerCase() ||
        (was.collation ?? null) !== next.collation ||
        was.nullable !== next.nullable ||
        next.name !== change.name
      );
    }
    default:
      return false;
  }
}

function alterColumn(
  b: Builder,
  ref: ObjectRef,
  name: string,
  next: ColumnDefinition,
  current: ColumnDef | undefined,
): void {
  const table = qualify(ref);
  const col = quoteIdentifier(name);
  const alter = (sql: string) => b.add(`ALTER TABLE ${table} ALTER COLUMN ${col} ${sql}`);
  const type = checkFragment(next.dataType, 'type');
  const typeChanged = !current || current.dataType.toLowerCase() !== next.dataType.toLowerCase();
  const collationChanged = !current || (current.collation ?? null) !== next.collation;
  if (typeChanged || collationChanged) {
    const collate = next.collation === null ? '' : ` COLLATE ${quoteIdentifier(next.collation)}`;
    alter(`TYPE ${type}${collate} USING ${col}::${type}`);
  }
  if (!current || current.nullable !== next.nullable) alter(next.nullable ? 'DROP NOT NULL' : 'SET NOT NULL');
  if (next.autoIncrement && !(current?.autoIncrement ?? false))
    throw onExistingTable('make a column auto-increment');
  const defaultSql = next.autoIncrement ? (current?.default ?? null) : b.defaultSql(next.default);
  if (!current || current.default !== defaultSql)
    alter(defaultSql === null ? 'DROP DEFAULT' : `SET DEFAULT ${defaultSql}`);
  if (!current || (current.comment ?? null) !== next.comment)
    b.comment(`COLUMN ${table}.${col}`, next.comment);
  if (next.name !== name) b.add(`ALTER TABLE ${table} RENAME COLUMN ${col} TO ${quoteIdentifier(next.name)}`);
}

function alterTable(
  b: Builder,
  ref: ObjectRef,
  changes: TableChange[],
  current: TableStructure | null,
): void {
  const table = qualify(ref);
  const alter = (sql: string) => b.add(`ALTER TABLE ${table} ${sql}`);
  if ((current?.indexes.length ?? 0) > 0 && changes.some((change) => rewritesTable(change, current)))
    b.warn(INDEX_BLOCKS);
  for (const change of changes) {
    switch (change.kind) {
      case 'addColumn': {
        // DuckDB adds no column with a constraint: NOT NULL follows once the column (and its default) is there.
        const { column } = change;
        alter(`ADD COLUMN ${b.columnSql(ref, column, false)}`);
        if (!column.nullable) alter(`ALTER COLUMN ${quoteIdentifier(column.name)} SET NOT NULL`);
        if (column.comment !== null)
          b.comment(`COLUMN ${table}.${quoteIdentifier(column.name)}`, column.comment);
        if (change.after !== undefined)
          b.warn(`DuckDB adds ${quoteIdentifier(column.name)} as the last column; it cannot place it.`);
        break;
      }
      case 'alterColumn':
        alterColumn(
          b,
          ref,
          change.name,
          change.column,
          current?.columns.find((c) => c.name === change.name),
        );
        break;
      case 'dropColumn':
        alter(`DROP COLUMN ${quoteIdentifier(change.name)}`);
        break;
      case 'renameColumn':
        alter(`RENAME COLUMN ${quoteIdentifier(change.name)} TO ${quoteIdentifier(change.newName)}`);
        break;
      case 'addIndex':
        b.index(ref, change.index);
        break;
      case 'dropIndex':
        b.add(`DROP INDEX ${qualify({ schema: ref.schema, name: change.name })}`);
        break;
      case 'setPrimaryKey':
        if (change.columns === null || change.columns.length === 0)
          throw onExistingTable('drop a primary key');
        if (current?.primaryKey) throw onExistingTable('change a primary key');
        alter(`ADD PRIMARY KEY ${columnList(change.columns)}`);
        break;
      case 'setComment':
        b.comment(`TABLE ${table}`, change.comment);
        break;
      case 'addForeignKey':
        throw onExistingTable('add a foreign key');
      case 'dropForeignKey':
        throw onExistingTable('drop a foreign key');
      case 'addCheck':
        throw onExistingTable('add a check');
      case 'dropCheck':
        throw onExistingTable('drop a check');
      case 'addUnique':
        throw onExistingTable('add a unique constraint');
      case 'dropUnique':
        throw onExistingTable('drop a unique constraint');
    }
  }
}

/** The keyword DROP takes for an object kind, and its name. */
function dropTarget(ref: ObjectRef): { keyword: string; name: string } {
  switch (ref.kind) {
    case 'table':
      return { keyword: 'TABLE', name: qualify(ref) };
    case 'view':
      return { keyword: 'VIEW', name: qualify(ref) };
    case 'sequence':
      return { keyword: 'SEQUENCE', name: qualify(ref) };
    case 'index':
      return { keyword: 'INDEX', name: qualify(ref) };
    case 'type':
      return { keyword: 'TYPE', name: qualify(ref) };
    case 'schema':
      return { keyword: 'SCHEMA', name: quoteIdentifier(ref.name) };
    default:
      throw suiteError(
        'UNSUPPORTED',
        `DuckDB connections here can't drop objects of kind ${String(ref.kind)}.`,
      );
  }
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
    case 'dropObject': {
      const { keyword, name } = dropTarget(op.ref);
      b.add(`DROP ${keyword} ${name}${op.cascade ? ' CASCADE' : ''}`);
      break;
    }
    case 'truncateTable':
      if (op.restartIdentity || op.cascade)
        throw suiteError('UNSUPPORTED', "DuckDB's TRUNCATE has no RESTART IDENTITY or CASCADE.");
      b.add(`TRUNCATE TABLE ${qualify(op.ref)}`);
      break;
    case 'renameObject': {
      const keyword = op.ref.kind === 'table' ? 'TABLE' : op.ref.kind === 'view' ? 'VIEW' : null;
      if (keyword === null)
        throw suiteError('UNSUPPORTED', `DuckDB can't rename objects of kind ${String(op.ref.kind)}.`);
      b.add(`ALTER ${keyword} ${qualify(op.ref)} RENAME TO ${quoteIdentifier(op.newName)}`);
      break;
    }
    case 'createSchema':
      b.add(`CREATE SCHEMA ${quoteIdentifier(op.name)}`);
      break;
    case 'createDatabase':
      throw suiteError('UNSUPPORTED', 'DuckDB opens one database per connection.', {
        hint: 'Open or create another DuckDB file as its own connection.',
      });
  }
  return b.result();
}
