import type { ColumnDef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { displayChoices, fkDisplayKey, isTextColumn, KEYS_ONLY, pickDisplayColumn } from '../display';

// The display column (database 1.x §3.2): the user's choice while it exists, then a name heuristic, then the first
// plain text column, else keys only. JSON, binary, enums and the key itself are never chosen.

const column = (
  name: string,
  dataType: string,
  baseType = dataType,
  extra: Partial<ColumnDef> = {},
): ColumnDef => ({
  name,
  ordinal: 0,
  dataType,
  baseType,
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

const table = (...columns: ColumnDef[]): Pick<TableStructure, 'columns'> => ({ columns });

describe('isTextColumn', () => {
  it.each([
    ['varchar(255)', 'varchar'],
    ['character varying(255)', 'varchar'],
    ['character varying', 'character varying'],
    ['text', 'text'],
    ['citext', 'citext'],
    ['char(2)', 'char'],
    ['TEXT', 'TEXT'],
    ['nvarchar(50)', 'nvarchar'],
    ['longtext', 'longtext'],
    ['VARCHAR(100)', 'VARCHAR'],
  ])('%s is text', (dataType, baseType) => {
    expect(isTextColumn(column('c', dataType, baseType))).toBe(true);
  });

  it.each([
    ['jsonb', 'jsonb'],
    ['json', 'json'],
    ['blob', 'blob'],
    ['bytea', 'bytea'],
    ['uuid', 'uuid'],
    ['integer', 'int4'],
    ['text[]', '_text'],
    ['', ''],
  ])('%s is not', (dataType, baseType) => {
    expect(isTextColumn(column('c', dataType, baseType))).toBe(false);
  });

  it('an enum is not text, whatever its type name says', () => {
    expect(isTextColumn(column('c', "enum('a','b')", 'enum', { enumValues: ['a', 'b'] }))).toBe(false);
    expect(isTextColumn(column('c', 'mood', 'text', { enumValues: ['happy'] }))).toBe(false);
  });
});

describe('pickDisplayColumn', () => {
  const customers = table(
    column('id', 'integer', 'int4'),
    column('country_code', 'char(2)', 'bpchar'),
    column('email', 'text'),
    column('full_name', 'varchar(200)', 'varchar'),
    column('notes', 'text'),
  );

  it('takes the first well-known name in DISPLAY_NAMES order', () => {
    expect(pickDisplayColumn(customers, ['id'], null)).toBe('full_name');
    expect(
      pickDisplayColumn(
        table(column('id', 'int'), column('email', 'text'), column('name', 'text')),
        ['id'],
        null,
      ),
    ).toBe('name');
    expect(pickDisplayColumn(table(column('id', 'int'), column('Title', 'TEXT')), ['id'], null)).toBe(
      'Title',
    );
  });

  it('then a name ending in "name"', () => {
    expect(
      pickDisplayColumn(
        table(column('id', 'int'), column('notes', 'text'), column('customer_name', 'text')),
        ['id'],
        null,
      ),
    ).toBe('customer_name');
  });

  it('then the first plain text column', () => {
    expect(
      pickDisplayColumn(
        table(column('id', 'int'), column('payload', 'jsonb'), column('notes', 'text')),
        ['id'],
        null,
      ),
    ).toBe('notes');
  });

  it('else none: keys only', () => {
    expect(
      pickDisplayColumn(
        table(column('id', 'int'), column('payload', 'jsonb'), column('avatar', 'bytea')),
        ['id'],
        null,
      ),
    ).toBeNull();
  });

  it('never chooses a key column, JSON, binary or an enum, even by name', () => {
    const tricky = table(
      column('name', 'text'),
      column('title', 'jsonb'),
      column('label', 'bytea'),
      column('code', "enum('a')", 'enum', { enumValues: ['a'] }),
      column('remark', 'text'),
    );
    expect(pickDisplayColumn(tricky, ['name'], null)).toBe('remark');
  });

  it('the override wins while that column exists, and is ignored once dropped', () => {
    expect(pickDisplayColumn(customers, ['id'], 'notes')).toBe('notes');
    expect(pickDisplayColumn(customers, ['id'], 'dropped')).toBe('full_name');
    expect(pickDisplayColumn(customers, ['id'], 'id')).toBe('full_name');
  });

  it('the keys-only override stays keys only', () => {
    expect(pickDisplayColumn(customers, ['id'], KEYS_ONLY)).toBeNull();
  });

  it('displayChoices lists the non-key text columns in table order', () => {
    expect(displayChoices(customers, ['id'])).toEqual(['country_code', 'email', 'full_name', 'notes']);
    expect(displayChoices(customers, ['id', 'email'])).toEqual(['country_code', 'full_name', 'notes']);
  });
});

describe('fkDisplayKey', () => {
  it('names the connection and the referenced table', () => {
    expect(
      fkDisplayKey('c1', {
        connectionId: 'c1',
        database: 'shop',
        schema: 'public',
        name: 'customers',
        kind: 'table',
      }),
    ).toBe('tableBrowser.fkDisplay:c1:shop.public.customers');
  });
});
