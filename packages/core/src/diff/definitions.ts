import type {
  CheckDef,
  ColumnDef,
  ColumnDefinition,
  DefaultValue,
  ForeignKeyDef,
  ForeignKeyDefinition,
  IndexDef,
  IndexDefinition,
  TableDefinition,
  TableStructure,
  UniqueDef,
} from '@suite/contracts';

import { moved, movedDefault, type CompareContext, type Side } from './context';

// A table as the diff reads it (WP 5.12 §2.3): each unique constraint once, as a constraint (Postgres and MySQL
// list it as an index too), the primary key apart from the indexes, and the checks the engine adds by itself left
// out. And as a TableDefinition the target's dialect can create, its names moved to the target's scope.

const sameColumns = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name, i) => name === b[i]);

/** An index's plain column names, or null when it has expressions or a predicate. */
const plainColumns = (index: IndexDef): string[] | null =>
  index.where === null && index.columns.every((c) => c.name !== null && c.expression === null)
    ? index.columns.map((c) => c.name ?? '')
    : null;

/** The table's indexes, without the primary key's and those backing a unique constraint. */
export function indexesOf(table: TableStructure): IndexDef[] {
  return table.indexes.filter((index) => {
    if (index.primary) return false;
    if (!index.unique) return true;
    const columns = plainColumns(index);
    return !table.uniques.some(
      (u) => u.name === index.name || (columns !== null && sameColumns(u.columns, columns)),
    );
  });
}

export const checksOf = (ctx: CompareContext, table: TableStructure): CheckDef[] =>
  table.checks.filter((check) => !ctx.rules.impliedCheck(check, table));

/** SQLite names its automatic unique indexes itself, and refuses that name in DDL. */
const constraintName = (name: string): string | null =>
  name === '' || name.startsWith('sqlite_autoindex_') ? null : name;

/** A default as the catalog reports it, as a DefaultValue. */
export function defaultValue(text: string | null): DefaultValue {
  if (text === null) return { kind: 'none' };
  if (/^null(::[\w\s]+)?$/i.test(text.trim())) return { kind: 'null' };
  return { kind: 'expression', sql: text };
}

export function columnDefinition(ctx: CompareContext, column: ColumnDef, side: Side): ColumnDefinition {
  return {
    name: column.name,
    dataType: moved(ctx, column.dataType, side),
    nullable: column.nullable,
    // An auto-increment column's default is its sequence: the dialect writes it.
    default:
      column.autoIncrement || column.default === null
        ? { kind: 'none' }
        : defaultValue(movedDefault(ctx, column.default, side)),
    autoIncrement: column.autoIncrement,
    comment: column.comment,
    collation: column.collation,
  };
}

export function indexDefinition(ctx: CompareContext, index: IndexDef, side: Side): IndexDefinition {
  return {
    name: index.name,
    columns: index.columns.map((c) => ({
      ...(c.name !== null ? { name: c.name } : { expression: moved(ctx, c.expression ?? '', side) }),
      ...(c.order === null ? {} : { order: c.order }),
    })),
    unique: index.unique,
    ...(index.method === null ? {} : { method: index.method }),
    ...(index.where === null ? {} : { where: moved(ctx, index.where, side) }),
  };
}

/** The schema a foreign key points into, moved when it is the source's own (or unnamed). */
export function referencedSchema(ctx: CompareContext, fk: ForeignKeyDef, side: Side): string | null {
  if (side === 'target') return fk.referencedSchema;
  return fk.referencedSchema === null || fk.referencedSchema === ctx.from ? ctx.to : fk.referencedSchema;
}

export const foreignKeyDefinition = (
  ctx: CompareContext,
  fk: ForeignKeyDef,
  side: Side,
): ForeignKeyDefinition => ({
  name: fk.name,
  columns: fk.columns,
  referencedSchema: referencedSchema(ctx, fk, side),
  referencedTable: fk.referencedTable,
  referencedColumns: fk.referencedColumns,
  onUpdate: fk.onUpdate,
  onDelete: fk.onDelete,
});

export const uniqueDefinition = (u: UniqueDef) => ({ name: constraintName(u.name), columns: u.columns });

export const checkDefinition = (ctx: CompareContext, check: CheckDef, side: Side) => ({
  name: constraintName(check.name),
  expression: moved(ctx, check.expression, side),
});

/**
 * The table as the target's dialect creates it, in the target's scope. Foreign keys only with `withForeignKeys`:
 * elsewhere they are items of their own, added once every table exists.
 */
export function definitionOf(
  ctx: CompareContext,
  table: TableStructure,
  side: Side,
  withForeignKeys: boolean,
): TableDefinition {
  return {
    database: ctx.targetScope.database,
    schema: ctx.targetScope.schema,
    name: table.ref.name,
    columns: table.columns.map((c) => columnDefinition(ctx, c, side)),
    primaryKey: table.primaryKey !== null && table.primaryKey.length > 0 ? table.primaryKey : null,
    indexes: indexesOf(table).map((index) => indexDefinition(ctx, index, side)),
    foreignKeys: withForeignKeys ? table.foreignKeys.map((fk) => foreignKeyDefinition(ctx, fk, side)) : [],
    checks: checksOf(ctx, table).map((check) => checkDefinition(ctx, check, side)),
    uniques: table.uniques.map(uniqueDefinition),
    comment: table.comment,
    options: ctx.rules.tableOptions(table, side === 'target' || ctx.sameEngine),
  };
}
