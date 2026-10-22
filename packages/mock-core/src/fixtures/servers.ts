import type { CellValue, ForeignKeyDef, ObjectKind, ObjectRef, TableStructure } from '@suite/contracts';

import { hashString, seededRng } from '../runtime/random';
import { isMysqlFamily, typeFor, type MockEngine } from './engines';
import {
  SHOP_ENUMS,
  SHOP_ROUTINES,
  SHOP_SEQUENCES,
  SHOP_TABLES,
  SHOP_VIEWS,
  type ShopColumn,
  type ShopRoutine,
  type ShopTable,
} from './shop';

// The databases a mock connection serves: built from the shop schema for the connection's engine. Table rows are
// generated on first use and then edited in place; huge tables generate each row from its index instead.

/** Rows of a relation. `stored` is the editable array, or null for generated, read-only data. */
export interface MockRows {
  count(): number;
  at(index: number): CellValue[] | undefined;
  stored(): CellValue[][] | null;
}

export interface MockRelation {
  kind: 'table' | 'view' | 'materializedView';
  database: string;
  schema: string | null;
  name: string;
  /** The table definition (for views: the columns they show from their base table). */
  table: ShopTable;
  /** Views: the query text. */
  definition: string | null;
  rows: MockRows;
}

export interface MockSchema {
  name: string | null;
  isSystem: boolean;
  relations: Map<string, MockRelation>;
  routines: ShopRoutine[];
  sequences: string[];
  types: { name: string; values: string[] }[];
}

export interface MockDatabase {
  name: string;
  /** Keyed by schema name; '' for engines without schemas. */
  schemas: Map<string, MockSchema>;
}

export interface MockServer {
  engine: MockEngine;
  connectionId: string;
  databases: Map<string, MockDatabase>;
  defaultDatabase: string;
  defaultSchema: string | null;
}

export const schemaKey = (schema: string | null): string => schema ?? '';

function generatedRows(table: ShopTable): MockRows {
  let rows: CellValue[][] | null = null;
  const materialize = (): CellValue[][] => {
    if (!rows) {
      const rng = seededRng(hashString(`${table.schema}.${table.name}`));
      rows = Array.from({ length: table.rows }, (_, i) => table.columns.map((c) => c.gen(i, rng)));
    }
    return rows;
  };
  return {
    count: () => (rows ? rows.length : table.rows),
    at: (index) => materialize()[index],
    stored: materialize,
  };
}

/** Rows computed from their index: for huge tables that must never be materialized. */
export function lazyRows(count: number, rowAt: (index: number) => CellValue[]): MockRows {
  return {
    count: () => count,
    at: (index) => (index >= 0 && index < count ? rowAt(index) : undefined),
    stored: () => null,
  };
}

export function emptySchema(name: string | null, isSystem = false): MockSchema {
  return { name, isSystem, relations: new Map(), routines: [], sequences: [], types: [] };
}

function shopSchema(
  engine: MockEngine,
  database: string,
  schema: string | null,
  which: 'public' | 'analytics' | 'all',
): MockSchema {
  const model = emptySchema(schema);
  const tables = SHOP_TABLES.filter((t) => which === 'all' || t.schema === which);
  for (const table of tables) {
    model.relations.set(table.name, {
      kind: 'table',
      database,
      schema,
      name: table.name,
      table,
      definition: null,
      rows: generatedRows(table),
    });
  }
  if (which === 'analytics') return model;
  for (const view of SHOP_VIEWS) {
    if (view.kind === 'materializedView' && engine !== 'postgres') continue;
    const base = model.relations.get(view.base);
    if (!base) continue;
    const at = view.columns.map((name) => base.table.columns.findIndex((c) => c.name === name));
    const columns = at.flatMap((i) => base.table.columns[i] ?? []);
    model.relations.set(view.name, {
      kind: view.kind,
      database,
      schema,
      name: view.name,
      table: {
        ...base.table,
        name: view.name,
        columns,
        primaryKey: null,
        uniques: [],
        indexes: [],
        checks: [],
        triggers: [],
      },
      definition: view.definition,
      rows: {
        count: () => base.rows.count(),
        at: (index) => {
          const row = base.rows.at(index);
          return row ? at.map((i) => row[i] ?? null) : undefined;
        },
        stored: () => null,
      },
    });
  }
  if (engine !== 'sqlite')
    model.routines = SHOP_ROUTINES.filter((r) => r.kind === 'function' || engine !== 'mariadb');
  if (engine === 'postgres' || engine === 'mariadb') model.sequences = [...SHOP_SEQUENCES];
  if (engine === 'postgres') model.types = SHOP_ENUMS.map((e) => ({ ...e, values: [...e.values] }));
  return model;
}

/** An archived copy of `orders`, for the second MySQL database. */
function archiveSchema(database: string): MockSchema {
  const model = emptySchema(null);
  const orders = SHOP_TABLES.find((t) => t.name === 'orders');
  if (orders) {
    const table: ShopTable = {
      ...orders,
      name: 'orders_2024',
      rows: 500,
      triggers: [],
      comment: 'Orders placed in 2024',
    };
    model.relations.set(table.name, {
      kind: 'table',
      database,
      schema: null,
      name: table.name,
      table,
      definition: null,
      rows: generatedRows(table),
    });
  }
  return model;
}

/** The databases a connection to `engine` serves. */
export function buildServer(connectionId: string, engine: MockEngine): MockServer {
  const databases = new Map<string, MockDatabase>();
  const add = (name: string, schemas: MockSchema[]): void => {
    databases.set(name, { name, schemas: new Map(schemas.map((s) => [schemaKey(s.name), s])) });
  };
  switch (engine) {
    case 'postgres':
      add('postgres', [
        emptySchema('public'),
        emptySchema('pg_catalog', true),
        emptySchema('information_schema', true),
      ]);
      add('shop', [
        shopSchema(engine, 'shop', 'public', 'public'),
        shopSchema(engine, 'shop', 'analytics', 'analytics'),
        emptySchema('pg_catalog', true),
        emptySchema('information_schema', true),
      ]);
      return { engine, connectionId, databases, defaultDatabase: 'shop', defaultSchema: 'public' };
    case 'mysql':
      add('shop', [shopSchema(engine, 'shop', null, 'all')]);
      add('shop_archive', [archiveSchema('shop_archive')]);
      return { engine, connectionId, databases, defaultDatabase: 'shop', defaultSchema: null };
    case 'mariadb':
      add('shop_dev', [shopSchema(engine, 'shop_dev', null, 'all')]);
      return { engine, connectionId, databases, defaultDatabase: 'shop_dev', defaultSchema: null };
    case 'sqlite':
      add('main', [shopSchema(engine, 'main', null, 'all')]);
      return { engine, connectionId, databases, defaultDatabase: 'main', defaultSchema: null };
  }
}

export function refOf(server: MockServer, relation: MockRelation): ObjectRef {
  return {
    connectionId: server.connectionId,
    database: relation.database,
    schema: relation.schema,
    name: relation.name,
    kind: relation.kind,
  };
}

const structures = new WeakMap<MockRelation, TableStructure>();

function columnDef(engine: MockEngine, table: ShopTable, column: ShopColumn, ordinal: number) {
  const dataType = typeFor(engine, column);
  const params = /\((\d+)(?:,\s*(\d+))?\)/.exec(dataType);
  const numeric = column.kind === 'decimal';
  const isPrimaryKey = table.primaryKey?.includes(column.name) ?? false;
  return {
    name: column.name,
    ordinal,
    dataType,
    baseType: dataType.replace(/\(.*\)/, '').toLowerCase(),
    length: params && !numeric ? Number(params[1]) : null,
    precision: params && numeric ? Number(params[1]) : null,
    scale: params && numeric ? Number(params[2] ?? 0) : null,
    nullable: isPrimaryKey ? false : (column.nullable ?? true),
    default: column.autoIncrement && engine !== 'postgres' ? null : (column.default ?? null),
    autoIncrement: column.autoIncrement ?? false,
    identity: null,
    generated: null,
    comment: column.comment ?? null,
    collation: column.kind === 'text' && isMysqlFamily(engine) ? 'utf8mb4_0900_ai_ci' : null,
    enumValues: column.enumValues ?? null,
    isPrimaryKey,
    foreignKey: column.fk
      ? { schema: engine === 'postgres' ? 'public' : null, table: column.fk.table, column: column.fk.column }
      : null,
  };
}

/** What schema.table reports for a relation (spec 02 §2.4). */
export function structureOf(server: MockServer, relation: MockRelation): TableStructure {
  const cached = structures.get(relation);
  if (cached) return cached;
  const { engine } = server;
  const { table } = relation;
  const isTable = relation.kind === 'table';
  const fkSchema = engine === 'postgres' ? relation.schema : null;
  const referencedBy = isTable
    ? [...(server.databases.get(relation.database)?.schemas.values() ?? [])].flatMap((schema) =>
        [...schema.relations.values()].flatMap((other) =>
          other.kind !== 'table'
            ? []
            : other.table.columns
                .filter((c) => c.fk?.table === relation.name)
                .map((c) => ({
                  schema: other.schema,
                  table: other.name,
                  name: `${other.name}_${c.name}_fkey`,
                  columns: [c.name],
                }))
                .concat(
                  (other.table.foreignKeys ?? [])
                    .filter(
                      (fk) =>
                        fk.referencedTable === relation.name &&
                        (fk.referencedSchema ?? other.schema) === relation.schema,
                    )
                    .map((fk) => ({
                      schema: other.schema,
                      table: other.name,
                      name: fk.name,
                      columns: fk.columns,
                    })),
                ),
        ),
      )
    : [];
  const structure: TableStructure = {
    ref: refOf(server, relation),
    columns: table.columns.map((c, i) => columnDef(engine, table, c, i + 1)),
    primaryKey: isTable ? table.primaryKey : null,
    indexes: isTable
      ? [
          ...(table.primaryKey
            ? [
                {
                  name: isMysqlFamily(engine) ? 'PRIMARY' : `${table.name}_pkey`,
                  columns: table.primaryKey.map((name) => ({ name, expression: null, order: null })),
                  unique: true,
                  primary: true,
                  method: engine === 'sqlite' ? null : 'btree',
                  where: null,
                },
              ]
            : []),
          ...[
            ...(table.uniques ?? []).map((u) => ({ ...u, unique: true })),
            ...(table.indexes ?? []).map((i) => ({ ...i, unique: i.unique ?? false })),
          ].map((index) => ({
            name: index.name,
            columns: index.columns.map((name) => ({ name, expression: null, order: null })),
            unique: index.unique,
            primary: false,
            method: engine === 'sqlite' ? null : 'btree',
            where: null,
          })),
        ]
      : [],
    foreignKeys: isTable
      ? table.columns
          .flatMap((c): ForeignKeyDef[] =>
            c.fk
              ? [
                  {
                    name: `${table.name}_${c.name}_fkey`,
                    columns: [c.name],
                    referencedSchema: fkSchema,
                    referencedTable: c.fk.table,
                    referencedColumns: [c.fk.column],
                    onUpdate: 'noAction' as const,
                    onDelete: c.fk.onDelete ?? 'noAction',
                  },
                ]
              : [],
          )
          .concat(table.foreignKeys ?? [])
      : [],
    referencedBy,
    checks: isTable ? (table.checks ?? []) : [],
    uniques: isTable ? (table.uniques ?? []) : [],
    triggers: isTable ? (table.triggers ?? []) : [],
    comment: table.comment ?? null,
    info:
      engine === 'postgres'
        ? { owner: 'shop_owner', tablespace: 'pg_default', estimatedRows: String(relation.rows.count()) }
        : isMysqlFamily(engine)
          ? { engine: 'InnoDB', collation: 'utf8mb4_0900_ai_ci', rows: String(relation.rows.count()) }
          : { rows: String(relation.rows.count()) },
    definition: relation.definition,
  };
  structures.set(relation, structure);
  return structure;
}

/** Forgets cached structures after a structure change: foreign keys make tables depend on each other. */
export function invalidateStructures(database: MockDatabase): void {
  for (const schema of database.schemas.values())
    for (const relation of schema.relations.values()) structures.delete(relation);
}

/** Every object kind a schema holds, as the explorer lists them. */
export function objectKindsIn(schema: MockSchema): ObjectKind[] {
  const kinds = new Set<ObjectKind>();
  for (const r of schema.relations.values()) kinds.add(r.kind);
  for (const r of schema.routines) kinds.add(r.kind);
  if (schema.sequences.length > 0) kinds.add('sequence');
  if (schema.types.length > 0) kinds.add('type');
  return [...kinds];
}
