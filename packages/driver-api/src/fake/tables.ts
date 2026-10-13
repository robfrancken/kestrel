import {
  suiteError,
  type CellValue,
  type ColumnDef,
  type ColumnDefinition,
  type EditValue,
  type SuiteErrorException,
  type ObjectRef,
  type TableChange,
  type TableDefinition,
  type TableStructure,
} from '@suite/contracts';

import type { FakeRef } from './ops';
import { baseTypeOf, sameValue, typeParams } from './values';

// The fake engine's data: databases hold tables and views by "schema.name"; rows are arrays in column order.

export interface FakeTable {
  kind: 'table' | 'view';
  /** For views: the definition of the table they show. Names of constraints and indexes are always set. */
  def: TableDefinition;
  rows: CellValue[][];
  nextId: number;
  /** Views: the table they show. */
  viewOf: FakeRef | null;
}

export interface FakeDatabase {
  schemas: Set<string>;
  tables: Map<string, FakeTable>;
}

export const tableKey = (ref: FakeRef): string => `${ref.schema}\u0000${ref.name}`;

export function newDatabase(): FakeDatabase {
  return { schemas: new Set(['public']), tables: new Map() };
}

export function cloneDatabase(db: FakeDatabase): FakeDatabase {
  return { schemas: new Set(db.schemas), tables: structuredClone(db.tables) };
}

const queryError = (message: string, engineCode: string): SuiteErrorException =>
  suiteError('QUERY_ERROR', message, { engineCode });

export function findTable(db: FakeDatabase, ref: FakeRef): FakeTable {
  const table = db.tables.get(tableKey(ref));
  if (!table) throw queryError(`relation "${ref.schema}.${ref.name}" does not exist`, '42P01');
  return table;
}

/** The rows a table or view shows: a view reads its table's current rows. */
export function rowsOf(db: FakeDatabase, table: FakeTable): { def: TableDefinition; rows: CellValue[][] } {
  if (table.kind === 'view' && table.viewOf) {
    const base = findTable(db, table.viewOf);
    return { def: base.def, rows: base.rows };
  }
  return { def: table.def, rows: table.rows };
}

export function columnIndex(def: TableDefinition, column: string): number {
  const index = def.columns.findIndex((c) => c.name === column);
  if (index < 0) throw queryError(`column "${column}" does not exist`, '42703');
  return index;
}

/** Fills in generated constraint and index names, Postgres-style, so later changes can refer to them. */
export function normalizeDefinition(table: TableDefinition): TableDefinition {
  const def = structuredClone(table);
  const name = (parts: string[], suffix: string): string => [def.name, ...parts, suffix].join('_');
  def.indexes = def.indexes.map((index) => ({
    ...index,
    name:
      index.name ??
      name(
        index.columns.map((c) => c.name ?? 'expr'),
        'idx',
      ),
  }));
  def.foreignKeys = def.foreignKeys.map((fk) => ({ ...fk, name: fk.name ?? name(fk.columns, 'fkey') }));
  def.uniques = def.uniques.map((u) => ({ ...u, name: u.name ?? name(u.columns, 'key') }));
  def.checks = def.checks.map((check, i) => ({
    ...check,
    name: check.name ?? name([], i === 0 ? 'check' : `check${i}`),
  }));
  return def;
}

function defaultFor(table: FakeTable, column: ColumnDefinition): CellValue {
  if (column.autoIncrement) return table.nextId++;
  switch (column.default.kind) {
    case 'literal':
      return column.default.value;
    default:
      return null;
  }
}

function resolve(table: FakeTable, column: ColumnDefinition, value: EditValue | undefined): CellValue {
  if (value === undefined || (typeof value === 'object' && value !== null && '$default' in value))
    return defaultFor(table, column);
  return value;
}

function checkRow(table: FakeTable, row: CellValue[], skip: number | null): void {
  const { def } = table;
  def.columns.forEach((column, i) => {
    if (!column.nullable && row[i] === null)
      throw queryError(`null value in column "${column.name}" violates not-null constraint`, '23502');
  });
  const keys = [
    ...(def.primaryKey ? [def.primaryKey] : []),
    ...def.uniques.map((u) => u.columns),
    ...def.indexes.filter((i) => i.unique).map((i) => i.columns.flatMap((c) => (c.name ? [c.name] : []))),
  ];
  for (const key of keys) {
    const at = key.map((c) => columnIndex(def, c));
    const values = at.map((i) => row[i] ?? null);
    if (values.some((v) => v === null)) continue;
    const clash = table.rows.some(
      (other, r) => r !== skip && at.every((i, k) => sameValue(other[i] ?? null, values[k] ?? null)),
    );
    if (clash)
      throw queryError(`duplicate key value violates unique constraint on (${key.join(', ')})`, '23505');
  }
}

export function insertRow(table: FakeTable, values: Record<string, EditValue>): CellValue[] {
  for (const column of Object.keys(values)) columnIndex(table.def, column);
  const row = table.def.columns.map((column) => resolve(table, column, values[column.name]));
  for (const [i, column] of table.def.columns.entries()) {
    const value = row[i];
    if (column.autoIncrement && typeof value === 'number' && value >= table.nextId) table.nextId = value + 1;
  }
  checkRow(table, row, null);
  table.rows.push(row);
  return row;
}

export function matchingRows(table: FakeTable, key: Record<string, CellValue>): number[] {
  const at = Object.entries(key).map(([column, value]) => [columnIndex(table.def, column), value] as const);
  const matches: number[] = [];
  table.rows.forEach((row, r) => {
    const hit = at.every(([i, value]) =>
      value === null ? row[i] === null : row[i] !== null && sameValue(row[i] ?? null, value),
    );
    if (hit) matches.push(r);
  });
  return matches;
}

export function updateRow(table: FakeTable, r: number, set: Record<string, EditValue>): CellValue[] {
  const current = table.rows[r];
  if (!current) throw suiteError('INTERNAL', 'FakeDriver: row vanished');
  const row = [...current];
  for (const [column, value] of Object.entries(set)) {
    const i = columnIndex(table.def, column);
    const definition = table.def.columns[i];
    if (definition) row[i] = resolve(table, definition, value);
  }
  checkRow(table, row, r);
  table.rows[r] = row;
  return row;
}

/** Applies one ALTER TABLE change to the definition and, where columns move, to the rows. */
export function alterTable(table: FakeTable, change: TableChange): void {
  const def = table.def;
  switch (change.kind) {
    case 'addColumn': {
      if (def.columns.some((c) => c.name === change.column.name))
        throw queryError(`column "${change.column.name}" already exists`, '42701');
      def.columns.push(change.column);
      for (const row of table.rows) row.push(defaultFor(table, change.column));
      return;
    }
    case 'alterColumn': {
      const i = columnIndex(def, change.name);
      def.columns[i] = change.column;
      return;
    }
    case 'dropColumn': {
      const i = columnIndex(def, change.name);
      def.columns.splice(i, 1);
      for (const row of table.rows) row.splice(i, 1);
      if (def.primaryKey?.includes(change.name)) def.primaryKey = null;
      def.indexes = def.indexes.filter((x) => !x.columns.some((c) => c.name === change.name));
      def.uniques = def.uniques.filter((u) => !u.columns.includes(change.name));
      def.foreignKeys = def.foreignKeys.filter((fk) => !fk.columns.includes(change.name));
      return;
    }
    case 'renameColumn': {
      const i = columnIndex(def, change.name);
      const column = def.columns[i];
      if (column) def.columns[i] = { ...column, name: change.newName };
      const rename = (c: string): string => (c === change.name ? change.newName : c);
      def.primaryKey = def.primaryKey?.map(rename) ?? null;
      def.indexes = def.indexes.map((x) => ({
        ...x,
        columns: x.columns.map((c) => (c.name === undefined ? c : { ...c, name: rename(c.name) })),
      }));
      def.uniques = def.uniques.map((u) => ({ ...u, columns: u.columns.map(rename) }));
      def.foreignKeys = def.foreignKeys.map((fk) => ({ ...fk, columns: fk.columns.map(rename) }));
      return;
    }
    case 'addIndex':
      def.indexes.push(change.index);
      break;
    case 'dropIndex':
      def.indexes = def.indexes.filter((x) => x.name !== change.name);
      return;
    case 'addForeignKey':
      def.foreignKeys.push(change.foreignKey);
      break;
    case 'dropForeignKey':
      def.foreignKeys = def.foreignKeys.filter((fk) => fk.name !== change.name);
      return;
    case 'addCheck':
      def.checks.push({ name: change.name, expression: change.expression });
      break;
    case 'dropCheck':
      def.checks = def.checks.filter((c) => c.name !== change.name);
      return;
    case 'addUnique':
      def.uniques.push({ name: change.name, columns: change.columns });
      break;
    case 'dropUnique':
      def.uniques = def.uniques.filter((u) => u.name !== change.name);
      return;
    case 'setPrimaryKey':
      def.primaryKey = change.columns;
      return;
    case 'setComment':
      def.comment = change.comment;
      return;
  }
  table.def = normalizeDefinition(def);
}

function columnDef(table: TableDefinition, column: ColumnDefinition, ordinal: number): ColumnDef {
  const fk = table.foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === column.name);
  const defaultText =
    column.default.kind === 'none'
      ? null
      : column.default.kind === 'null'
        ? 'NULL'
        : column.default.kind === 'expression'
          ? column.default.sql
          : JSON.stringify(column.default.value);
  return {
    name: column.name,
    ordinal,
    dataType: column.dataType,
    baseType: baseTypeOf(column.dataType),
    ...typeParams(column.dataType),
    nullable: column.nullable,
    default: defaultText,
    autoIncrement: column.autoIncrement,
    identity: null,
    generated: null,
    comment: column.comment,
    collation: column.collation,
    enumValues: null,
    isPrimaryKey: table.primaryKey?.includes(column.name) ?? false,
    foreignKey: fk
      ? { schema: fk.referencedSchema, table: fk.referencedTable, column: fk.referencedColumns[0] ?? '' }
      : null,
  };
}

/** What the introspector reports for a table or view. `ref` is echoed with its database. */
export function structureOf(db: FakeDatabase, table: FakeTable, ref: ObjectRef): TableStructure {
  const { def, rows } = rowsOf(db, table);
  const isView = table.kind === 'view';
  const referencedBy = isView
    ? []
    : [...db.tables.values()].flatMap((other) =>
        other.kind === 'table'
          ? other.def.foreignKeys
              .filter(
                (fk) => fk.referencedTable === def.name && (fk.referencedSchema ?? 'public') === def.schema,
              )
              .map((fk) => ({
                schema: other.def.schema,
                table: other.def.name,
                name: fk.name ?? '',
                columns: fk.columns,
              }))
          : [],
      );
  return {
    ref,
    columns: def.columns.map((column, i) => columnDef(def, column, i + 1)),
    primaryKey: isView ? null : def.primaryKey,
    indexes: isView
      ? []
      : [
          ...(def.primaryKey
            ? [
                {
                  name: `${def.name}_pkey`,
                  columns: def.primaryKey.map((name) => ({ name, expression: null, order: null })),
                  unique: true,
                  primary: true,
                  method: 'btree',
                  where: null,
                },
              ]
            : []),
          ...def.indexes.map((index) => ({
            name: index.name ?? '',
            columns: index.columns.map((c) => ({
              name: c.name ?? null,
              expression: c.expression ?? null,
              order: c.order ?? null,
            })),
            unique: index.unique,
            primary: false,
            method: index.method ?? 'btree',
            where: index.where ?? null,
          })),
        ],
    foreignKeys: isView ? [] : def.foreignKeys.map((fk) => ({ ...fk, name: fk.name ?? '' })),
    referencedBy,
    checks: isView ? [] : def.checks.map((c) => ({ name: c.name ?? '', expression: c.expression })),
    uniques: isView ? [] : def.uniques.map((u) => ({ name: u.name ?? '', columns: u.columns })),
    triggers: [],
    comment: isView ? null : def.comment,
    info: { rows: String(rows.length) },
    definition:
      isView && table.viewOf ? `SELECT * FROM "${table.viewOf.schema}"."${table.viewOf.name}"` : null,
  };
}
