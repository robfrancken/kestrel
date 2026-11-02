import type { ColumnDef, ColumnDefinition, TableDefinition, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { cockroachdbDialectFor } from '#driver-postgres/profiles/cockroachdb/dialect';

// CockroachDB's dialect (WP 5.6 plan §2.2, Task 4.3): Postgres's SQL, with unique_rowid() keys (Q6), schema changes
// one statement at a time, CockroachDB's types and its CANCEL statements.

const dialect = cockroachdbDialectFor();

const definition = (
  name: string,
  dataType: string,
  extra: Partial<ColumnDefinition> = {},
): ColumnDefinition => ({
  name,
  dataType,
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});

const table: TableDefinition = {
  database: 'defaultdb',
  schema: 'public',
  name: 't',
  columns: [definition('id', 'INT8', { nullable: false, autoIncrement: true }), definition('a', 'STRING')],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  checks: [],
  uniques: [],
  comment: null,
  options: {},
};

const columnDef = (name: string, extra: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  ordinal: 1,
  dataType: 'bigint',
  baseType: 'int8',
  length: null,
  precision: null,
  scale: null,
  nullable: false,
  default: null,
  autoIncrement: false,
  identity: null,
  generated: null,
  comment: null,
  collation: null,
  enumValues: null,
  isPrimaryKey: false,
  foreignKey: null,
  ...extra,
});

const structureOf = (columns: ColumnDef[]): TableStructure => ({
  ref: { connectionId: '', database: 'defaultdb', schema: 'public', name: 't', kind: 'table' },
  columns,
  primaryKey: null,
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
});

const alter = async (column: ColumnDefinition, current: ColumnDef) =>
  dialect.structure(
    {
      kind: 'alterTable',
      ref: structureOf([]).ref,
      changes: [{ kind: 'alterColumn', name: current.name, column }],
    },
    structureOf([current]),
  );

describe('cockroachdbDialectFor', () => {
  it('is CockroachDB’s, with the cockroachdb SQL rules', () => {
    expect(dialect).toMatchObject({
      engine: 'cockroachdb',
      sqlToolsDialect: 'cockroachdb',
      formatterLanguage: 'postgresql',
      parameterStyle: 'dollarNumber',
    });
    expect(dialect).not.toHaveProperty('security');
  });

  it('lists CockroachDB’s type names', () => {
    const names = dialect.typeCatalog().map((type) => type.name);
    expect(names).toEqual(expect.arrayContaining(['STRING', 'BYTES', 'INT8', 'UUID', 'JSONB', 'GEOMETRY']));
    expect(new Set(names).size).toBe(names.length);
  });

  it('writes an auto-increment column as unique_rowid(), and runs schema changes one statement at a time', async () => {
    const result = await dialect.structure({ kind: 'createTable', table }, null);
    expect(result.statements[0]).toContain('"id" INT8 DEFAULT unique_rowid() NOT NULL');
    expect(result.statements[0]).not.toContain('IDENTITY');
    expect(result.transactional).toBe(false);
  });

  it('adds and drops unique_rowid() as a default when auto-increment changes', async () => {
    expect(
      (await alter(definition('id', 'bigint', { nullable: false, autoIncrement: true }), columnDef('id')))
        .statements,
    ).toEqual(['ALTER TABLE "public"."t" ALTER COLUMN "id" SET DEFAULT unique_rowid()']);
    expect(
      (
        await alter(
          definition('id', 'bigint', { nullable: false }),
          columnDef('id', { autoIncrement: true, default: 'unique_rowid()' }),
        )
      ).statements,
    ).toEqual(['ALTER TABLE "public"."t" ALTER COLUMN "id" DROP DEFAULT']);
  });

  it('runs every schema change outside a transaction, even one Postgres runs inside one', () => {
    expect(dialect.structure({ kind: 'createSchema', database: null, name: 's' }, null)).toEqual({
      statements: ['CREATE SCHEMA "s"'],
      warnings: [],
      transactional: false,
    });
  });
});

describe('kill', () => {
  const SESSION = '14d2355b9cccbca50000000000000001';

  it('cancels the session’s queries, or the session, by its id', () => {
    expect(dialect.kill?.({ processId: SESSION, mode: 'query' })).toBe(
      `CANCEL QUERIES IF EXISTS (SELECT query_id FROM [SHOW CLUSTER QUERIES] WHERE session_id = '${SESSION}')`,
    );
    expect(dialect.kill?.({ processId: SESSION, mode: 'connection', backendStartedAt: null })).toBe(
      `CANCEL SESSION IF EXISTS '${SESSION}'`,
    );
  });

  it('refuses anything but a 32-digit hexadecimal session id', () => {
    for (const processId of ["1'; DROP TABLE t; --", '42', `${SESSION}0`, SESSION.toUpperCase(), ''])
      expect(() => dialect.kill?.({ processId, mode: 'query' }), processId).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT' }),
      );
  });
});
