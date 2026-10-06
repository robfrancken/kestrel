import { describe, expect, it } from 'vitest';

import { commandOf, toColumnMeta, type ColumnField } from '../src/columns';

// WP 1.2 item 3: column metadata from mysql2's field packets, and `command` from the statement's first keyword.

const NOT_NULL = 1;
const field = (extra: Partial<ColumnField>): ColumnField => ({
  name: 'id',
  table: 't',
  orgTable: 'customers',
  orgName: 'id',
  schema: 'shop',
  columnType: 3,
  characterSet: 63,
  flags: NOT_NULL,
  columnLength: 11,
  ...extra,
});

describe('toColumnMeta', () => {
  it('takes source from orgTable, orgName and db', () => {
    expect(toColumnMeta(field({ name: 'customer_id' }))).toEqual({
      name: 'customer_id',
      typeName: 'INT',
      kind: 'number',
      nullable: false,
      source: { database: 'shop', schema: null, table: 'customers', column: 'id' },
    });
  });

  it('has no source for an expression', () => {
    expect(
      toColumnMeta(field({ name: '1 + 1', table: '', orgTable: '', orgName: '', schema: '' })).source,
    ).toBeNull();
  });

  it('reads nullability from the NOT_NULL flag', () => {
    expect(toColumnMeta(field({ flags: 0 })).nullable).toBe(true);
  });

  it('tells TEXT from BLOB by charset 63 and reads unsigned from the flags', () => {
    expect(toColumnMeta(field({ columnType: 252, characterSet: 224 }))).toMatchObject({
      typeName: 'TEXT',
      kind: 'text',
    });
    expect(toColumnMeta(field({ columnType: 252, characterSet: 63 }))).toMatchObject({
      typeName: 'BLOB',
      kind: 'binary',
    });
    expect(toColumnMeta(field({ columnType: 8, flags: 32 }))).toMatchObject({
      typeName: 'BIGINT UNSIGNED',
      kind: 'bigint',
    });
  });
});

describe('commandOf', () => {
  it.each([
    ['select 1', 'SELECT'],
    ['  /* hi */ -- note\n  Insert into t values (1)', 'INSERT'],
    ['# comment\nUPDATE t SET a = 1', 'UPDATE'],
    ['CREATE TABLE t (a int)', 'CREATE TABLE'],
    ['create or replace view v as select 1', 'CREATE VIEW'],
    ['CREATE UNIQUE INDEX i ON t (a)', 'CREATE INDEX'],
    ['CREATE DEFINER=`root`@`%` PROCEDURE p() BEGIN END', 'CREATE PROCEDURE'],
    ['drop temporary table if exists t', 'DROP TABLE'],
    ['ALTER TABLE t ADD COLUMN b int', 'ALTER TABLE'],
    ['(SELECT 1) UNION (SELECT 2)', 'SELECT'],
    ['START TRANSACTION', 'START TRANSACTION'],
    ['', null],
  ])('%j → %s', (sql, command) => {
    expect(commandOf(sql)).toBe(command);
  });
});
