import {
  suiteError,
  type CellKind,
  type CellValue,
  type ColumnDefinition,
  type StructureOperation,
  type TableChange,
} from '@suite/contracts';

import {
  emptySchema,
  invalidateStructures,
  schemaKey,
  type MockDatabase,
  type MockRelation,
  type MockServer,
} from '../fixtures/servers';
import type { ShopColumn, ShopTable } from '../fixtures/shop';
import { omit } from './omit';

// structure.apply on the in-memory model: the change takes effect, then schema.invalidated tells the windows.

const queryError = (message: string, engineCode: string) =>
  suiteError('QUERY_ERROR', message, { engineCode });

/** The CellKind a declared type suggests, for tables created through the structure editor. */
function kindOf(dataType: string): CellKind {
  const base = dataType
    .toLowerCase()
    .replace(/\(.*\)/, '')
    .trim();
  if (/int|serial/.test(base)) return base.includes('big') ? 'bigint' : 'number';
  if (/numeric|decimal|money/.test(base)) return 'decimal';
  if (/real|double|float/.test(base)) return 'number';
  if (/bool/.test(base)) return 'boolean';
  if (/json/.test(base)) return 'json';
  if (/bytea|blob|binary/.test(base)) return 'binary';
  if (base === 'date') return 'date';
  if (/timestamp|datetime/.test(base)) return 'timestamp';
  if (/^time/.test(base)) return 'time';
  if (base === 'interval') return 'interval';
  if (base === 'uuid') return 'uuid';
  if (base.endsWith('[]')) return 'array';
  if (/char|text|clob|string/.test(base)) return 'text';
  return 'other';
}

function shopColumn(column: ColumnDefinition): ShopColumn {
  return {
    name: column.name,
    kind: kindOf(column.dataType),
    type: column.dataType,
    nullable: column.nullable,
    autoIncrement: column.autoIncrement,
    ...(column.comment === null ? {} : { comment: column.comment }),
    ...(column.default.kind === 'expression' ? { default: column.default.sql } : {}),
    gen: () => null,
  };
}

function databaseOf(server: MockServer, name: string | null): MockDatabase {
  const db = server.databases.get(name ?? server.defaultDatabase);
  if (!db)
    throw suiteError('DATABASE_NOT_FOUND', `database "${name ?? ''}" does not exist`, {
      engineCode: '3D000',
    });
  return db;
}

function relationIn(server: MockServer, db: MockDatabase, schema: string | null, name: string): MockRelation {
  const key = server.engine === 'postgres' ? schemaKey(schema ?? server.defaultSchema) : '';
  const relation = db.schemas.get(key)?.relations.get(name);
  if (!relation) throw queryError(`relation "${name}" does not exist`, '42P01');
  return relation;
}

/** Copies a relation's definition before changing it: fixture definitions are shared by every connection. */
function own(relation: MockRelation): { table: ShopTable; rows: CellValue[][] } {
  relation.table = { ...relation.table, columns: [...relation.table.columns] };
  const rows = relation.rows.stored();
  if (!rows)
    throw suiteError('UNSUPPORTED', `The mock core can't change the structure of "${relation.name}"`);
  return { table: relation.table, rows };
}

function alter(relation: MockRelation, change: TableChange): void {
  const { table, rows } = own(relation);
  const at = (name: string): number => {
    const i = table.columns.findIndex((c) => c.name === name);
    if (i < 0) throw queryError(`column "${name}" does not exist`, '42703');
    return i;
  };
  switch (change.kind) {
    case 'addColumn': {
      if (table.columns.some((c) => c.name === change.column.name))
        throw queryError(`column "${change.column.name}" already exists`, '42701');
      const position =
        change.after === undefined ? table.columns.length : change.after === null ? 0 : at(change.after) + 1;
      table.columns.splice(position, 0, shopColumn(change.column));
      for (const row of rows)
        row.splice(
          position,
          0,
          change.column.default.kind === 'literal' ? change.column.default.value : null,
        );
      return;
    }
    case 'alterColumn':
      table.columns[at(change.name)] = shopColumn(change.column);
      return;
    case 'dropColumn': {
      const i = at(change.name);
      table.columns.splice(i, 1);
      for (const row of rows) row.splice(i, 1);
      table.primaryKey = table.primaryKey?.includes(change.name) ? null : table.primaryKey;
      return;
    }
    case 'renameColumn': {
      const i = at(change.name);
      const column = table.columns[i];
      if (column) table.columns[i] = { ...column, name: change.newName };
      table.primaryKey = table.primaryKey?.map((c) => (c === change.name ? change.newName : c)) ?? null;
      return;
    }
    case 'addIndex':
      table.indexes = [
        ...(table.indexes ?? []),
        {
          name:
            change.index.name ??
            `${table.name}_${change.index.columns.map((c) => c.name ?? 'expr').join('_')}_idx`,
          columns: change.index.columns.flatMap((c) => (c.name === undefined ? [] : [c.name])),
          unique: change.index.unique,
        },
      ];
      return;
    case 'dropIndex':
      table.indexes = (table.indexes ?? []).filter((i) => i.name !== change.name);
      return;
    case 'addForeignKey': {
      const [column] = change.foreignKey.columns;
      const i = at(column ?? '');
      const current = table.columns[i];
      if (current)
        table.columns[i] = {
          ...current,
          fk: {
            table: change.foreignKey.referencedTable,
            column: change.foreignKey.referencedColumns[0] ?? 'id',
            onDelete: change.foreignKey.onDelete,
          },
        };
      return;
    }
    case 'dropForeignKey':
      table.columns = table.columns.map((c) => {
        if (!c.fk || `${table.name}_${c.name}_fkey` !== change.name) return c;
        return omit(c, 'fk');
      });
      return;
    case 'addCheck':
      table.checks = [
        ...(table.checks ?? []),
        { name: change.name ?? `${table.name}_check`, expression: change.expression },
      ];
      return;
    case 'dropCheck':
      table.checks = (table.checks ?? []).filter((c) => c.name !== change.name);
      return;
    case 'addUnique':
      table.uniques = [
        ...(table.uniques ?? []),
        { name: change.name ?? `${table.name}_${change.columns.join('_')}_key`, columns: change.columns },
      ];
      return;
    case 'dropUnique':
      table.uniques = (table.uniques ?? []).filter((u) => u.name !== change.name);
      return;
    case 'setPrimaryKey':
      table.primaryKey = change.columns;
      return;
    case 'setComment':
      if (change.comment === null) delete table.comment;
      else table.comment = change.comment;
      return;
  }
}

/** Applies a structure operation to a connection's model. */
export function applyStructure(server: MockServer, database: string | null, op: StructureOperation): void {
  switch (op.kind) {
    case 'createTable': {
      const db = databaseOf(server, op.table.database ?? database);
      const key = server.engine === 'postgres' ? schemaKey(op.table.schema ?? server.defaultSchema) : '';
      const schema = db.schemas.get(key);
      if (!schema) throw queryError(`schema "${op.table.schema ?? ''}" does not exist`, '3F000');
      if (schema.relations.has(op.table.name))
        throw queryError(`relation "${op.table.name}" already exists`, '42P07');
      const rows: CellValue[][] = [];
      const table: ShopTable = {
        name: op.table.name,
        schema: 'public',
        rows: 0,
        columns: op.table.columns.map(shopColumn),
        primaryKey: op.table.primaryKey,
        uniques: op.table.uniques.map((u, i) => ({
          name: u.name ?? `${op.table.name}_key${i || ''}`,
          columns: u.columns,
        })),
        indexes: op.table.indexes.map((x, i) => ({
          name: x.name ?? `${op.table.name}_idx${i || ''}`,
          columns: x.columns.flatMap((c) => (c.name ? [c.name] : [])),
          unique: x.unique,
        })),
        checks: op.table.checks.map((c, i) => ({
          name: c.name ?? `${op.table.name}_check${i || ''}`,
          expression: c.expression,
        })),
        ...(op.table.comment === null ? {} : { comment: op.table.comment }),
      };
      schema.relations.set(op.table.name, {
        kind: 'table',
        database: db.name,
        schema: schema.name,
        name: op.table.name,
        table,
        definition: null,
        rows: { count: () => rows.length, at: (i) => rows[i], stored: () => rows },
      });
      invalidateStructures(db);
      return;
    }
    case 'alterTable': {
      const db = databaseOf(server, op.ref.database ?? database);
      const relation = relationIn(server, db, op.ref.schema, op.ref.name);
      for (const change of op.changes) alter(relation, change);
      invalidateStructures(db);
      return;
    }
    case 'dropObject': {
      if (op.ref.kind === 'database') {
        if (!server.databases.delete(op.ref.name))
          throw suiteError('DATABASE_NOT_FOUND', `database "${op.ref.name}" does not exist`);
        return;
      }
      const db = databaseOf(server, op.ref.database ?? database);
      if (op.ref.kind === 'schema') {
        if (!db.schemas.delete(op.ref.name))
          throw queryError(`schema "${op.ref.name}" does not exist`, '3F000');
        return;
      }
      const key = server.engine === 'postgres' ? schemaKey(op.ref.schema ?? server.defaultSchema) : '';
      const schema = db.schemas.get(key);
      const removed =
        schema?.relations.delete(op.ref.name) ||
        (schema &&
          schema.routines.length !==
            (schema.routines = schema.routines.filter((r) => r.name !== op.ref.name)).length) ||
        (schema &&
          schema.sequences.length !==
            (schema.sequences = schema.sequences.filter((s) => s !== op.ref.name)).length) ||
        (schema &&
          schema.types.length !== (schema.types = schema.types.filter((t) => t.name !== op.ref.name)).length);
      if (!removed) throw queryError(`${op.ref.kind} "${op.ref.name}" does not exist`, '42704');
      invalidateStructures(db);
      return;
    }
    case 'truncateTable': {
      const db = databaseOf(server, op.ref.database ?? database);
      const rows = relationIn(server, db, op.ref.schema, op.ref.name).rows.stored();
      if (!rows) throw suiteError('UNSUPPORTED', `The mock core can't truncate "${op.ref.name}"`);
      rows.length = 0;
      return;
    }
    case 'renameObject': {
      const db = databaseOf(server, op.ref.database ?? database);
      const relation = relationIn(server, db, op.ref.schema, op.ref.name);
      const key = server.engine === 'postgres' ? schemaKey(op.ref.schema ?? server.defaultSchema) : '';
      const schema = db.schemas.get(key);
      if (schema?.relations.has(op.newName))
        throw queryError(`relation "${op.newName}" already exists`, '42P07');
      schema?.relations.delete(op.ref.name);
      relation.name = op.newName;
      relation.table = { ...relation.table, name: op.newName };
      schema?.relations.set(op.newName, relation);
      invalidateStructures(db);
      return;
    }
    case 'createSchema': {
      if (server.engine !== 'postgres') throw suiteError('UNSUPPORTED', 'This engine has no schemas');
      const db = databaseOf(server, op.database ?? database);
      if (db.schemas.has(op.name)) throw queryError(`schema "${op.name}" already exists`, '42P06');
      db.schemas.set(op.name, emptySchema(op.name));
      return;
    }
    case 'createDatabase': {
      if (server.engine === 'sqlite') throw suiteError('UNSUPPORTED', 'SQLite has one database per file');
      if (server.databases.has(op.name)) throw queryError(`database "${op.name}" already exists`, '42P04');
      const schemas = new Map([
        [
          server.engine === 'postgres' ? 'public' : '',
          emptySchema(server.engine === 'postgres' ? 'public' : null),
        ],
      ]);
      server.databases.set(op.name, { name: op.name, schemas });
      return;
    }
  }
}
