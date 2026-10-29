import type {
  ColumnDef,
  ColumnDefinition,
  FilterGroup,
  ObjectRef,
  TableChange,
  TableDefinition,
  TableStructure,
} from '@suite/contracts';
import { splitStatements } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { redshiftDialectFor } from '#driver-postgres/profiles/redshift/dialect';

// Redshift's dialect (WP 5.6 plan §2.3, Task 5.4): literals that end in the same place whether Redshift reads
// backslashes as escapes or not (Q8), from_hex binary, filters cast to VARCHAR(65535), IDENTITY(1, 1), no RETURNING,
// and the structure changes Redshift can't make refused before anything runs.

const dialect = redshiftDialectFor();
const ref: ObjectRef = { connectionId: '', database: 'dev', schema: 'public', name: 't', kind: 'table' };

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

const columnDef = (name: string, dataType: string, extra: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  ordinal: 1,
  dataType,
  baseType: dataType,
  length: null,
  precision: null,
  scale: null,
  nullable: true,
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
  ref,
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

const alter = async (
  changes: TableChange[],
  current = structureOf([columnDef('name', 'character varying(20)')]),
) => dialect.structure({ kind: 'alterTable', ref, changes }, current);

describe('redshiftDialectFor', () => {
  it('is Redshift’s, with the redshift SQL rules and formatter', () => {
    expect(dialect).toMatchObject({
      engine: 'redshift',
      sqlToolsDialect: 'redshift',
      formatterLanguage: 'redshift',
      parameterStyle: 'dollarNumber',
    });
    expect(dialect).not.toHaveProperty('security');
    expect(dialect).not.toHaveProperty('kill');
    expect(dialect.typeCatalog().map((type) => type.name)).toEqual(
      expect.arrayContaining(['VARCHAR', 'SUPER', 'VARBYTE', 'GEOMETRY', 'TIMESTAMPTZ']),
    );
  });
});

describe('literals (Q8)', () => {
  it('doubles quotes and backslashes in a plain string, never E', () => {
    expect(dialect.literal("a\\'b")).toBe("'a\\\\''b'");
    expect(dialect.literal('plain')).toBe("'plain'");
    expect(dialect.literal({ $t: 'json', v: '{"a":"b\\\\c"}' })).toBe('\'{"a":"b\\\\\\\\c"}\'');
    for (let i = 0; i < 50; i++) expect(dialect.literal(`x${'\\'.repeat(i % 3)}'`)).not.toMatch(/^E/);
  });

  it('ends where it started under either backslash reading, for 1,000 strings of quotes, backslashes and semicolons', () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const alphabet = ["'", '\\', ';', 'a', ' ', '-', '/', '*', '$'];
    for (let i = 0; i < 1000; i++) {
      const value = Array.from(
        { length: 1 + Math.floor(random() * 12) },
        () => alphabet[Math.floor(random() * 9)],
      ).join('');
      const sql = `SELECT ${dialect.literal(value)}`;
      for (const reading of ['redshift', 'postgres'] as const)
        expect(
          splitStatements(sql, reading).map((s) => s.text),
          `${reading}: ${value}`,
        ).toEqual([sql]);
    }
  });

  it('writes binary with from_hex', () => {
    expect(dialect.literal({ $t: 'bytes', base64: Buffer.from('abc').toString('base64') })).toBe(
      "from_hex('616263')",
    );
    expect(dialect.literal({ $t: 'binary', hex: '0AFF', size: 2 })).toBe("from_hex('0aff')");
  });
});

describe('select', () => {
  it('casts a text filter to VARCHAR(65535): TEXT is VARCHAR(256) in Redshift', () => {
    const filters: FilterGroup = {
      type: 'group',
      id: 'g',
      enabled: true,
      op: 'and',
      items: [
        { type: 'condition', id: 'c', enabled: true, column: 'name', operator: 'contains', value: 'ab' },
      ],
    };
    const sql = dialect.select({ ref, columns: null, filters, sort: [], limit: 10, offset: 0 });
    expect(sql).toContain(`CAST("name" AS VARCHAR(65535)) ILIKE '%ab%'`);
    expect(sql).not.toContain('::text');
  });
});

describe('rowChanges', () => {
  it('writes no RETURNING', async () => {
    const [insert] = await dialect.rowChanges({
      ref,
      structure: structureOf([columnDef('name', 'character varying(20)')]),
      keyColumns: ['name'],
      changes: [{ op: 'insert', values: { name: 'x' } }],
      returning: false,
    });
    expect(insert).toBe(`INSERT INTO "public"."t" ("name") VALUES ('x')`);
  });
});

describe('structure', () => {
  const table: TableDefinition = {
    database: 'dev',
    schema: 'public',
    name: 't',
    columns: [
      definition('id', 'BIGINT', { nullable: false, autoIncrement: true }),
      definition('name', 'VARCHAR(20)'),
    ],
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    checks: [],
    uniques: [],
    comment: null,
    options: {},
  };

  it('creates a table with IDENTITY(1, 1) for auto-increment, outside a transaction', async () => {
    const result = await dialect.structure({ kind: 'createTable', table }, null);
    expect(result.statements[0]).toContain('"id" BIGINT IDENTITY(1, 1) NOT NULL');
    expect(result.transactional).toBe(false);
  });

  it('refuses what Redshift can’t do, naming it, before anything runs', async () => {
    const refusals: [string, () => unknown][] = [
      [
        'an index',
        () =>
          dialect.structure(
            {
              kind: 'createTable',
              table: { ...table, indexes: [{ name: null, columns: [{ name: 'id' }], unique: false }] },
            },
            null,
          ),
      ],
      [
        'a check',
        () =>
          dialect.structure(
            { kind: 'createTable', table: { ...table, checks: [{ name: null, expression: 'id > 0' }] } },
            null,
          ),
      ],
      [
        'add index',
        () =>
          alter([{ kind: 'addIndex', index: { name: null, columns: [{ name: 'name' }], unique: false } }]),
      ],
      ['add check', () => alter([{ kind: 'addCheck', name: null, expression: 'id > 0' }])],
      [
        'set not null',
        () =>
          alter([
            {
              kind: 'alterColumn',
              name: 'name',
              column: definition('name', 'character varying(20)', { nullable: false }),
            },
          ]),
      ],
      [
        'a default',
        () =>
          alter([
            {
              kind: 'alterColumn',
              name: 'name',
              column: definition('name', 'character varying(20)', {
                default: { kind: 'literal', value: 'x' },
              }),
            },
          ]),
      ],
      [
        'a shorter varchar',
        () =>
          alter([{ kind: 'alterColumn', name: 'name', column: definition('name', 'character varying(10)') }]),
      ],
      [
        'another type',
        () => alter([{ kind: 'alterColumn', name: 'name', column: definition('name', 'integer') }]),
      ],
      [
        'auto-increment',
        () =>
          alter([
            {
              kind: 'alterColumn',
              name: 'name',
              column: definition('name', 'character varying(20)', { autoIncrement: true }),
            },
          ]),
      ],
    ];
    for (const [what, attempt] of refusals) {
      let caught: unknown;
      try {
        await attempt();
      } catch (error) {
        caught = error;
      }
      expect(caught, what).toMatchObject({ code: 'INVALID_INPUT' });
      expect((caught as Error).message, what).toContain('Redshift');
    }
  });

  it('lengthens a VARCHAR, renames a column and changes its comment, without USING', async () => {
    expect(
      (
        await alter([
          {
            kind: 'alterColumn',
            name: 'name',
            column: definition('full_name', 'VARCHAR(100)', { comment: 'Shown' }),
          },
        ])
      ).statements,
    ).toEqual([
      'ALTER TABLE "public"."t" ALTER COLUMN "name" TYPE VARCHAR(100)',
      `COMMENT ON COLUMN "public"."t"."name" IS 'Shown'`,
      'ALTER TABLE "public"."t" RENAME COLUMN "name" TO "full_name"',
    ]);
  });

  it('adds one column per statement, as Redshift requires', async () => {
    expect(
      (
        await alter([
          { kind: 'addColumn', column: definition('a', 'INTEGER') },
          { kind: 'addColumn', column: definition('b', 'INTEGER') },
        ])
      ).statements,
    ).toEqual([
      'ALTER TABLE "public"."t" ADD COLUMN "a" INTEGER',
      'ALTER TABLE "public"."t" ADD COLUMN "b" INTEGER',
    ]);
  });
});
