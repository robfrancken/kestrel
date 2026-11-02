import type {
  ColumnDefinition,
  ObjectRef,
  StructureOperation,
  TableChange,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createClickhouseDialect } from '../src/dialect';
import { clickhouseType } from '../src/dialect/types';

// Plan §2.13: structure changes ClickHouse takes, one statement each, with their warnings; every other change is
// refused with UNSUPPORTED, and nothing runs in a transaction.

const dialect = createClickhouseDialect();
const ref: ObjectRef = { connectionId: '', database: 'db', schema: null, name: 't', kind: 'table' };
const col = (name: string, dataType: string, extra: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  dataType,
  nullable: false,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});
const current = {
  ref,
  columns: [
    {
      name: 'a',
      ordinal: 1,
      dataType: 'Int32',
      baseType: 'Int32',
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
      isPrimaryKey: true,
      foreignKey: null,
    },
  ],
  primaryKey: ['a'],
} as unknown as TableStructure;

const alter = (change: TableChange) =>
  dialect.structure({ kind: 'alterTable', ref, changes: [change] }, current) as {
    statements: string[];
    warnings: string[];
    transactional: boolean;
  };
const build = (op: StructureOperation) =>
  dialect.structure(op, current) as { statements: string[]; warnings: string[]; transactional: boolean };
const refused = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error as { code: string; hint?: string; message: string };
  }
  throw new Error('expected a refusal');
};

describe('structure', () => {
  it('adds a column, Nullable when nullable, with its default and comment', () => {
    expect(alter({ kind: 'addColumn', column: col('c', 'varchar(200)', { nullable: true }) })).toEqual({
      statements: ['ALTER TABLE `db`.`t` ADD COLUMN `c` Nullable(String)'],
      warnings: ['Existing rows get the default when read; nothing is rewritten.'],
      transactional: false,
    });
    expect(
      alter({
        kind: 'addColumn',
        column: col('n', 'integer', { default: { kind: 'literal', value: 5 }, comment: "it's" }),
      }).statements,
    ).toEqual(["ALTER TABLE `db`.`t` ADD COLUMN `n` Int32 DEFAULT 5 COMMENT 'it\\'s'"]);
    expect(
      alter({
        kind: 'addColumn',
        column: col('d', 'DateTime64(3)', { default: { kind: 'expression', sql: 'now64(3)' } }),
      }).statements,
    ).toEqual(['ALTER TABLE `db`.`t` ADD COLUMN `d` DateTime64(3) DEFAULT now64(3)']);
  });

  it('drops and renames a column, with their warnings', () => {
    expect(alter({ kind: 'dropColumn', name: 'c' })).toMatchObject({
      statements: ['ALTER TABLE `db`.`t` DROP COLUMN `c`'],
      warnings: ['This rewrites every part that holds the column, in the background.'],
    });
    expect(alter({ kind: 'renameColumn', name: 'a', newName: 'b' })).toMatchObject({
      statements: ['ALTER TABLE `db`.`t` RENAME COLUMN `a` TO `b`'],
      warnings: ['ClickHouse refuses to rename a column in the sorting, primary or partition key.'],
    });
  });

  it('changes a column’s comment only, and refuses any other change with the MODIFY COLUMN hint', () => {
    expect(
      alter({ kind: 'alterColumn', name: 'a', column: col('a', 'Int32', { comment: 'x' }) }),
    ).toMatchObject({
      statements: ["ALTER TABLE `db`.`t` COMMENT COLUMN `a` 'x'"],
      warnings: [],
    });
    expect(alter({ kind: 'alterColumn', name: 'a', column: col('a', 'Int32') }).statements).toEqual([]);
    for (const column of [
      col('a', 'Int64'),
      col('a', 'Int32', { nullable: true }),
      col('a', 'Int32', { default: { kind: 'literal', value: 1 } }),
    ])
      expect(refused(() => alter({ kind: 'alterColumn', name: 'a', column }))).toMatchObject({
        code: 'UNSUPPORTED',
        message: 'ClickHouse changes a column’s type or default with a mutation that rewrites the table.',
        hint: 'Run ALTER TABLE … MODIFY COLUMN in a query.',
      });
  });

  it('sets the table’s comment', () => {
    expect(alter({ kind: 'setComment', comment: 'probe comment' }).statements).toEqual([
      "ALTER TABLE `db`.`t` MODIFY COMMENT 'probe comment'",
    ]);
    expect(alter({ kind: 'setComment', comment: null }).statements).toEqual([
      "ALTER TABLE `db`.`t` MODIFY COMMENT ''",
    ]);
  });

  it('refuses indexes, foreign keys, checks, uniques and primary keys with UNSUPPORTED', () => {
    for (const change of [
      { kind: 'addIndex', index: { name: 'i', columns: [{ name: 'a' }], unique: false } },
      { kind: 'dropIndex', name: 'i' },
      {
        kind: 'addForeignKey',
        foreignKey: {
          name: 'f',
          columns: ['a'],
          referencedSchema: null,
          referencedTable: 'x',
          referencedColumns: ['id'],
          onUpdate: 'noAction',
          onDelete: 'noAction',
        },
      },
      { kind: 'dropForeignKey', name: 'f' },
      { kind: 'addCheck', name: null, expression: 'a > 0' },
      { kind: 'addUnique', name: null, columns: ['a'] },
      { kind: 'setPrimaryKey', columns: ['a'] },
    ] as TableChange[])
      expect(refused(() => alter(change)).code, change.kind).toBe('UNSUPPORTED');
  });

  it('creates a MergeTree table sorted by its primary key, or by tuple() without one', () => {
    const table = {
      database: 'db',
      schema: null,
      name: 't',
      columns: [col('id', 'integer'), col('name', 'text', { nullable: true, comment: 'the name' })],
      primaryKey: ['id'],
      indexes: [],
      foreignKeys: [],
      checks: [{ name: 'positive', expression: 'id > 0' }],
      uniques: [],
      comment: 'a table',
      options: {},
    };
    expect(build({ kind: 'createTable', table })).toEqual({
      statements: [
        "CREATE TABLE `db`.`t` (`id` Int32, `name` Nullable(String) COMMENT 'the name', CONSTRAINT `positive` CHECK id > 0) ENGINE = MergeTree ORDER BY (`id`) COMMENT 'a table'",
      ],
      warnings: [
        'The table uses the MergeTree engine, sorted by its primary key. ClickHouse keys aren’t unique.',
      ],
      transactional: false,
    });
    expect(
      build({ kind: 'createTable', table: { ...table, primaryKey: null, checks: [], comment: null } })
        .statements,
    ).toEqual([
      "CREATE TABLE `db`.`t` (`id` Int32, `name` Nullable(String) COMMENT 'the name') ENGINE = MergeTree ORDER BY tuple()",
    ]);
    for (const extra of [
      { indexes: [{ name: 'i', columns: [{ name: 'id' }], unique: false }] },
      { uniques: [{ name: null, columns: ['id'] }] },
      {
        foreignKeys: [
          {
            name: 'f',
            columns: ['id'],
            referencedSchema: null,
            referencedTable: 'x',
            referencedColumns: ['id'],
            onUpdate: 'noAction',
            onDelete: 'noAction',
          },
        ],
      },
    ] as const)
      expect(refused(() => build({ kind: 'createTable', table: { ...table, ...extra } as never })).code).toBe(
        'UNSUPPORTED',
      );
  });

  it('drops, truncates and renames objects, and creates databases', () => {
    expect(build({ kind: 'dropObject', ref, cascade: false }).statements).toEqual(['DROP TABLE `db`.`t`']);
    expect(build({ kind: 'dropObject', ref: { ...ref, kind: 'view' }, cascade: true }).statements).toEqual([
      'DROP VIEW `db`.`t`',
    ]);
    expect(
      build({ kind: 'dropObject', ref: { ...ref, kind: 'materializedView' }, cascade: false }).statements,
    ).toEqual(['DROP VIEW `db`.`t`']);
    expect(
      build({
        kind: 'dropObject',
        ref: { ...ref, database: null, name: 'db', kind: 'database' },
        cascade: false,
      }).statements,
    ).toEqual(['DROP DATABASE `db` SYNC']);
    expect(
      build({
        kind: 'dropObject',
        ref: { ...ref, database: null, name: 'f', kind: 'function' },
        cascade: false,
      }).statements,
    ).toEqual(['DROP FUNCTION `f`']);
    expect(build({ kind: 'truncateTable', ref, restartIdentity: false, cascade: false }).statements).toEqual([
      'TRUNCATE TABLE `db`.`t`',
    ]);
    expect(build({ kind: 'renameObject', ref, newName: 'u' }).statements).toEqual([
      'RENAME TABLE `db`.`t` TO `db`.`u`',
    ]);
    expect(
      build({
        kind: 'renameObject',
        ref: { ...ref, database: null, name: 'db', kind: 'database' },
        newName: 'd2',
      }).statements,
    ).toEqual(['RENAME DATABASE `db` TO `d2`']);
    expect(build({ kind: 'createDatabase', name: 'd', options: {} }).statements).toEqual([
      'CREATE DATABASE `d`',
    ]);
    expect(refused(() => build({ kind: 'createSchema', database: 'db', name: 's' })).code).toBe(
      'UNSUPPORTED',
    );
  });

  it('maps the generic types the core and the conformance use, and keeps ClickHouse’s own', () => {
    for (const [generic, native] of [
      ['integer', 'Int32'],
      ['bigint', 'Int64'],
      ['boolean', 'Bool'],
      ['text', 'String'],
      ['varchar(100)', 'String'],
      ['json', 'String'],
      ['timestamp', 'DateTime64(6)'],
      ['date', 'Date32'],
      ['bytea', 'String'],
      ['blob', 'String'],
      ['uuid', 'UUID'],
      ['numeric(10,2)', 'Decimal(10, 2)'],
      ['Int32', 'Int32'],
      ["DateTime64(3, 'UTC')", "DateTime64(3, 'UTC')"],
      ['Nullable(String)', 'Nullable(String)'],
    ] as const)
      expect(clickhouseType(generic, false), generic).toBe(native);
    expect(clickhouseType('Int32', true)).toBe('Nullable(Int32)');
    expect(clickhouseType('Nullable(Int32)', true)).toBe('Nullable(Int32)');
    expect(clickhouseType('Array(UInt8)', true)).toBe('Array(UInt8)');
    expect(refused(() => clickhouseType('Int32; DROP TABLE x', false)).code).toBe('INVALID_INPUT');
    expect(refused(() => clickhouseType('Int32 -- x', false)).code).toBe('INVALID_INPUT');
  });

  // Review of #517, item 1: a type is one type expression, so nothing of a column clause can follow it.
  it('takes one type expression: words at the top level, anything inside parentheses', () => {
    for (const type of [
      'INT UNSIGNED',
      'BIGINT UNSIGNED',
      "Enum8('a' = 1, 'b' = 2)",
      "DateTime64(3, 'UTC')",
      'Map(String, Array(Nullable(UInt8)))',
      'Tuple(a UInt8, b String)',
    ])
      expect(clickhouseType(type, false), type).toBe(type);
    for (const type of [
      'Int32, b Int32',
      'Int32 DEFAULT 1',
      'String MATERIALIZED lower(x)',
      'Int32 ALIAS 1',
      'Int32 EPHEMERAL',
      'String CODEC(ZSTD(1))',
      'DateTime TTL d + INTERVAL 1 DAY',
      "Int32 COMMENT 'x'",
      'Int32 SETTINGS max_compress_block_size = 1',
      'Int32 NULL',
      'Int32 NOT NULL',
      'Int32 = 1',
      'Int32 1',
      "Int32 'x'",
      'Int32 `x`',
      'Array(Int32) x',
      'Nullable(Int32)(1)',
      'Array(Int32) DEFAULT []',
    ])
      expect(refused(() => clickhouseType(type, false)).code, type).toBe('INVALID_INPUT');
  });
});
