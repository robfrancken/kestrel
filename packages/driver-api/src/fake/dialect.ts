import {
  suiteError,
  type CellValue,
  type ColumnDefinition,
  type DataTypeSpec,
  type EditValue,
  type ObjectRef,
  type StructureOperation,
  type TableChange,
} from '@suite/contracts';

import type { Dialect, StructureStatements } from '../types';
import { renderFilter, type FilterSql } from './filters';
import { withOp, type FakeRef } from './ops';
import { createFakeSecurity } from './security';

// The FakeDriver's dialect: Postgres-flavoured readable SQL plus the `-- fake:` trailer the engine executes.

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const quoteString = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** Fake sessions are bound to one database, so refs only need schema and name. */
export const fakeRef = (ref: ObjectRef): FakeRef => ({ schema: ref.schema ?? 'public', name: ref.name });

function literal(value: EditValue): string {
  if (value === null) return 'NULL';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw suiteError('INVALID_INPUT', `Cannot write ${value} as a literal`);
    return String(value);
  }
  if (typeof value === 'string') return quoteString(value);
  if ('$default' in value) return 'DEFAULT';
  switch (value.$t) {
    case 'bigint':
    case 'decimal':
      return value.v;
    case 'date':
      return `DATE ${quoteString(value.v)}`;
    case 'time':
      return `TIME ${quoteString(value.v)}`;
    case 'timestamp':
      return `${value.tz ? 'TIMESTAMPTZ' : 'TIMESTAMP'} ${quoteString(value.v)}`;
    case 'interval':
      return `INTERVAL ${quoteString(value.v)}`;
    case 'json':
    case 'other':
      return quoteString(value.v);
    case 'array':
      return `ARRAY[${value.v.map((v) => literal(v)).join(', ')}]`;
    case 'bytes': {
      const bytes = atob(value.base64);
      let hex = '';
      for (let i = 0; i < bytes.length; i++) hex += bytes.charCodeAt(i).toString(16).padStart(2, '0');
      return `'\\x${hex}'`;
    }
    case 'binary':
    case 'large':
      throw suiteError('INVALID_INPUT', 'A preview value cannot be written back; load the full value first');
  }
}

const filterSql: FilterSql = { quote, literal: (v: CellValue) => literal(v) };

function qualify(ref: ObjectRef): string {
  if (ref.kind === 'database' || ref.kind === 'schema') return quote(ref.name);
  return `${quote(ref.schema ?? 'public')}.${quote(ref.name)}`;
}

function columnSql(column: ColumnDefinition): string {
  let sql = `${quote(column.name)} ${column.dataType}`;
  if (!column.nullable) sql += ' NOT NULL';
  if (column.default.kind === 'null') sql += ' DEFAULT NULL';
  if (column.default.kind === 'literal') sql += ` DEFAULT ${literal(column.default.value)}`;
  if (column.default.kind === 'expression') sql += ` DEFAULT ${column.default.sql}`;
  return sql;
}

function changeSql(table: string, change: TableChange): string {
  const alter = `ALTER TABLE ${table}`;
  switch (change.kind) {
    case 'addColumn':
      return `${alter} ADD COLUMN ${columnSql(change.column)}`;
    case 'alterColumn':
      return `${alter} ALTER COLUMN ${quote(change.name)} TYPE ${change.column.dataType}`;
    case 'dropColumn':
      return `${alter} DROP COLUMN ${quote(change.name)}`;
    case 'renameColumn':
      return `${alter} RENAME COLUMN ${quote(change.name)} TO ${quote(change.newName)}`;
    case 'addIndex':
      return `CREATE ${change.index.unique ? 'UNIQUE ' : ''}INDEX ON ${table} (${change.index.columns
        .map((c) => (c.name !== undefined ? quote(c.name) : (c.expression ?? '')))
        .join(', ')})`;
    case 'dropIndex':
      return `DROP INDEX ${quote(change.name)}`;
    case 'addForeignKey': {
      const fk = change.foreignKey;
      return `${alter} ADD FOREIGN KEY (${fk.columns.map(quote).join(', ')}) REFERENCES ${quote(fk.referencedTable)} (${fk.referencedColumns.map(quote).join(', ')})`;
    }
    case 'dropForeignKey':
    case 'dropCheck':
    case 'dropUnique':
      return `${alter} DROP CONSTRAINT ${quote(change.name)}`;
    case 'addCheck':
      return `${alter} ADD CHECK (${change.expression})`;
    case 'addUnique':
      return `${alter} ADD UNIQUE (${change.columns.map(quote).join(', ')})`;
    case 'setPrimaryKey':
      return change.columns
        ? `${alter} ADD PRIMARY KEY (${change.columns.map(quote).join(', ')})`
        : `${alter} DROP CONSTRAINT IF EXISTS "pkey"`;
    case 'setComment':
      return `COMMENT ON TABLE ${table} IS ${change.comment === null ? 'NULL' : quoteString(change.comment)}`;
  }
}

function structure(op: StructureOperation): StructureStatements {
  switch (op.kind) {
    case 'createTable': {
      const t = op.table;
      const parts = t.columns.map(columnSql);
      if (t.primaryKey) parts.push(`PRIMARY KEY (${t.primaryKey.map(quote).join(', ')})`);
      const name = `${quote(t.schema ?? 'public')}.${quote(t.name)}`;
      const table = { ...t, schema: t.schema ?? 'public' };
      return {
        statements: [
          withOp(`CREATE TABLE ${name} (\n  ${parts.join(',\n  ')}\n)`, { op: 'createTable', table }),
        ],
        warnings: [],
        transactional: true,
      };
    }
    case 'alterTable': {
      const table = qualify(op.ref);
      return {
        statements: op.changes.map((change) =>
          withOp(changeSql(table, change), { op: 'alterTable', ref: fakeRef(op.ref), change }),
        ),
        warnings: op.changes
          .filter((c) => c.kind === 'dropColumn')
          .map((c) => `Dropping column "${c.name}" deletes its data.`),
        transactional: true,
      };
    }
    case 'dropObject': {
      const cascade = op.cascade ? ' CASCADE' : '';
      if (op.ref.kind === 'database')
        return {
          statements: [
            withOp(`DROP DATABASE ${quote(op.ref.name)}`, { op: 'dropDatabase', name: op.ref.name }),
          ],
          warnings: ['DROP DATABASE cannot run inside a transaction.'],
          transactional: false,
        };
      if (op.ref.kind === 'schema')
        return {
          statements: [
            withOp(`DROP SCHEMA ${quote(op.ref.name)}${cascade}`, { op: 'dropSchema', name: op.ref.name }),
          ],
          warnings: [],
          transactional: true,
        };
      const kind = op.ref.kind === 'view' ? 'view' : 'table';
      return {
        statements: [
          withOp(`DROP ${kind.toUpperCase()} ${qualify(op.ref)}${cascade}`, {
            op: 'drop',
            ref: fakeRef(op.ref),
            kind,
          }),
        ],
        warnings: [],
        transactional: true,
      };
    }
    case 'truncateTable':
      return {
        statements: [
          withOp(
            `TRUNCATE TABLE ${qualify(op.ref)}${op.restartIdentity ? ' RESTART IDENTITY' : ''}${op.cascade ? ' CASCADE' : ''}`,
            { op: 'truncate', ref: fakeRef(op.ref) },
          ),
        ],
        warnings: [],
        transactional: true,
      };
    case 'renameObject':
      return {
        statements: [
          withOp(`ALTER TABLE ${qualify(op.ref)} RENAME TO ${quote(op.newName)}`, {
            op: 'rename',
            ref: fakeRef(op.ref),
            newName: op.newName,
          }),
        ],
        warnings: [],
        transactional: true,
      };
    case 'createSchema':
      return {
        statements: [withOp(`CREATE SCHEMA ${quote(op.name)}`, { op: 'createSchema', name: op.name })],
        warnings: [],
        transactional: true,
      };
    case 'createDatabase':
      return {
        statements: [withOp(`CREATE DATABASE ${quote(op.name)}`, { op: 'createDatabase', name: op.name })],
        warnings: ['CREATE DATABASE cannot run inside a transaction.'],
        transactional: false,
      };
  }
}

const TYPES: DataTypeSpec[] = [
  { name: 'integer', category: 'numeric', params: 'none', aliases: ['int', 'int4'] },
  { name: 'bigint', category: 'numeric', params: 'none', aliases: ['int8'] },
  { name: 'numeric', category: 'numeric', params: 'precisionScale', aliases: ['decimal'] },
  { name: 'double precision', category: 'numeric', params: 'none', aliases: ['float8'] },
  { name: 'boolean', category: 'boolean', params: 'none', aliases: ['bool'] },
  { name: 'text', category: 'text', params: 'none' },
  { name: 'varchar', category: 'text', params: 'length', defaultLength: 255 },
  { name: 'date', category: 'datetime', params: 'none' },
  { name: 'time', category: 'datetime', params: 'none' },
  { name: 'timestamp', category: 'datetime', params: 'none' },
  { name: 'timestamptz', category: 'datetime', params: 'none' },
  { name: 'interval', category: 'datetime', params: 'none' },
  { name: 'json', category: 'json', params: 'none' },
  { name: 'uuid', category: 'uuid', params: 'none' },
  { name: 'bytea', category: 'binary', params: 'none' },
];

/** A dialect whose builders answer synchronously, as every built-in dialect's do: the fake's. */
export type FakeDialect = Omit<Dialect, 'select' | 'count' | 'rowChanges' | 'structure'> & {
  select(q: Parameters<Dialect['select']>[0]): string;
  count(q: Parameters<Dialect['count']>[0]): string;
  rowChanges(input: Parameters<Dialect['rowChanges']>[0]): string[];
  structure(op: StructureOperation, current: Parameters<Dialect['structure']>[1]): StructureStatements;
};

/** The FakeDriver's dialect. Deterministic: the same input gives byte-identical SQL. */
export function createFakeDialect(engine = 'fake'): FakeDialect {
  const security = createFakeSecurity({
    quoteIdentifier: quote,
    qualify,
    literal: (value) => literal(value),
  });
  return {
    engine,
    sqlToolsDialect: 'postgres',
    formatterLanguage: 'postgresql',
    quoteIdentifier: quote,
    qualify,
    literal: (value) => literal(value),
    select(q) {
      const columns = q.columns === null ? '*' : q.columns.map(quote).join(', ');
      const where = renderFilter(filterSql, q.filters);
      const order = q.sort.map((s) => `${quote(s.column)} ${s.direction.toUpperCase()}`).join(', ');
      const readable =
        `SELECT ${columns} FROM ${qualify(q.ref)}` +
        (where === null ? '' : ` WHERE ${where}`) +
        (order === '' ? '' : ` ORDER BY ${order}`) +
        ` LIMIT ${q.limit} OFFSET ${q.offset}`;
      return withOp(readable, {
        op: 'select',
        ref: fakeRef(q.ref),
        columns: q.columns,
        filters: q.filters,
        sort: q.sort,
        limit: q.limit,
        offset: q.offset,
      });
    },
    count(q) {
      const where = renderFilter(filterSql, q.filters);
      return withOp(
        `SELECT COUNT(*) AS "count" FROM ${qualify(q.ref)}${where === null ? '' : ` WHERE ${where}`}`,
        {
          op: 'count',
          ref: fakeRef(q.ref),
          filters: q.filters,
        },
      );
    },
    rowChanges({ ref, structure: current, keyColumns, changes, returning }) {
      const table = qualify(ref);
      const ordinal = new Map(current.columns.map((c) => [c.name, c.ordinal]));
      const ordered = (names: string[]): string[] => {
        for (const name of names)
          if (!ordinal.has(name))
            throw suiteError('INVALID_INPUT', `Unknown column "${name}" in ${ref.name}`);
        return [...names].sort((a, b) => (ordinal.get(a) ?? 0) - (ordinal.get(b) ?? 0));
      };
      const where = (key: Record<string, CellValue>): string => {
        for (const column of keyColumns)
          if (!(column in key)) throw suiteError('INVALID_INPUT', `Missing key column "${column}"`);
        return keyColumns
          .map((column) => {
            const value = key[column] ?? null;
            return value === null ? `${quote(column)} IS NULL` : `${quote(column)} = ${literal(value)}`;
          })
          .join(' AND ');
      };
      const tail = returning ? ' RETURNING *' : '';
      const keyOnly = (key: Record<string, CellValue>): Record<string, CellValue> =>
        Object.fromEntries(keyColumns.map((c) => [c, key[c] ?? null]));
      return changes.map((change) => {
        switch (change.op) {
          case 'insert': {
            const columns = ordered(Object.keys(change.values));
            const values = columns.map((c) => literal(change.values[c] ?? null));
            const readable =
              columns.length === 0
                ? `INSERT INTO ${table} DEFAULT VALUES${tail}`
                : `INSERT INTO ${table} (${columns.map(quote).join(', ')}) VALUES (${values.join(', ')})${tail}`;
            return withOp(readable, { op: 'insert', ref: fakeRef(ref), values: change.values, returning });
          }
          case 'update': {
            const columns = ordered(Object.keys(change.set));
            const set = columns.map((c) => `${quote(c)} = ${literal(change.set[c] ?? null)}`).join(', ');
            return withOp(`UPDATE ${table} SET ${set} WHERE ${where(change.key)}${tail}`, {
              op: 'update',
              ref: fakeRef(ref),
              key: keyOnly(change.key),
              set: change.set,
              returning,
            });
          }
          case 'delete':
            return withOp(`DELETE FROM ${table} WHERE ${where(change.key)}${tail}`, {
              op: 'delete',
              ref: fakeRef(ref),
              key: keyOnly(change.key),
              returning,
            });
        }
      });
    },
    structure: (op) => structure(op),
    explain: (sql) => `EXPLAIN ${sql}`,
    typeCatalog: () => structuredClone(TYPES),
    security,
    // fake_cancel and fake_terminate take the backend id, and the session's start when the core knows it, as string
    // literals; they answer whether a session matched.
    kill: ({ processId, mode, backendStartedAt }) =>
      `SELECT ${mode === 'query' ? 'fake_cancel' : 'fake_terminate'}(${literal(processId)}${
        backendStartedAt ? `, ${literal(backendStartedAt)}` : ''
      })`,
    parameterStyle: 'questionMark',
  };
}
