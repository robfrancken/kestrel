import type { ColumnDef, ObjectRef, RowChange, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createSqlserverDialect } from '../src/dialect';

// WP 5.3 plan §2.9 and Review Focus 6: OUTPUT for the changed rows, INTO a table variable where a trigger forbids a
// bare OUTPUT, IDENTITY_INSERT for an identity value, and the columns the server writes left out.

const dialect = createSqlserverDialect();
const ref: ObjectRef = { connectionId: '', database: null, schema: 'dbo', name: 't', kind: 'table' };
const column = (name: string, ordinal: number, more: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  ordinal,
  dataType: 'int',
  baseType: 'int',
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
  ...more,
});
const structure = (more: Partial<TableStructure> = {}): TableStructure => ({
  ref,
  columns: [
    column('id', 1, { identity: 'always', autoIncrement: true, nullable: false, isPrimaryKey: true }),
    column('name', 2, { dataType: 'nvarchar(50)', baseType: 'nvarchar', length: 50 }),
    column('version', 3, { dataType: 'rowversion', baseType: 'timestamp' }),
    column('total', 4, { generated: { expression: '[id] * 2', stored: false } }),
  ],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
  ...more,
});
const change = (changes: RowChange[], returning: boolean, more: Partial<TableStructure> = {}) =>
  dialect.rowChanges({ ref, structure: structure(more), keyColumns: ['id'], changes, returning });

describe('rowChanges', () => {
  it('writes INSERT, UPDATE and DELETE by key, with OUTPUT when asked', () => {
    expect(
      change(
        [
          { op: 'insert', values: { name: 'a' } },
          { op: 'update', key: { id: 1 }, set: { name: "it's" } },
          { op: 'delete', key: { id: 1 } },
        ],
        true,
      ),
    ).toEqual([
      "INSERT INTO [dbo].[t] ([name]) OUTPUT inserted.* VALUES (N'a')",
      "UPDATE [dbo].[t] SET [name] = N'it''s' OUTPUT inserted.* WHERE [id] = 1",
      'DELETE FROM [dbo].[t] OUTPUT deleted.* WHERE [id] = 1',
    ]);
    expect(change([{ op: 'insert', values: {} }], false)).toEqual(['INSERT INTO [dbo].[t] DEFAULT VALUES']);
  });

  it('never writes a rowversion or a computed column', () => {
    expect(
      change(
        [{ op: 'insert', values: { name: 'a', version: { $t: 'bytes', base64: 'AA==' }, total: 2 } }],
        false,
      ),
    ).toEqual(["INSERT INTO [dbo].[t] ([name]) VALUES (N'a')"]);
    expect(() => change([{ op: 'update', key: { id: 1 }, set: { total: 3 } }], false)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });

  it('stores a value typed into an identity column, with IDENTITY_INSERT', () => {
    expect(change([{ op: 'insert', values: { id: 7, name: 'a' } }], false)).toEqual([
      "SET IDENTITY_INSERT [dbo].[t] ON; INSERT INTO [dbo].[t] ([id], [name]) VALUES (7, N'a'); SET IDENTITY_INSERT [dbo].[t] OFF",
    ]);
  });

  it('returns the rows through a table variable on a table with an enabled trigger', () => {
    const triggers = [{ name: 'trg', timing: 'AFTER', events: ['INSERT'], definition: '', enabled: true }];
    expect(change([{ op: 'insert', values: { id: 7, name: 'a' } }], true, { triggers })).toEqual([
      'DECLARE @out TABLE ([id] [int] NULL, [name] [nvarchar](50) NULL, [version] binary(8) NULL, [total] [int] NULL); ' +
        'SET IDENTITY_INSERT [dbo].[t] ON; ' +
        "INSERT INTO [dbo].[t] ([id], [name]) OUTPUT inserted.* INTO @out VALUES (7, N'a'); " +
        'SET IDENTITY_INSERT [dbo].[t] OFF; SELECT * FROM @out;',
    ]);
    // A disabled trigger, or no returning, needs no table variable.
    expect(
      change([{ op: 'delete', key: { id: 1 } }], true, { triggers: [{ ...triggers[0]!, enabled: false }] }),
    ).toEqual(['DELETE FROM [dbo].[t] OUTPUT deleted.* WHERE [id] = 1']);
    expect(change([{ op: 'delete', key: { id: 1 } }], false, { triggers })).toEqual([
      'DELETE FROM [dbo].[t] WHERE [id] = 1',
    ]);
  });

  it("declares the table variable from each column's base type and size, never its type text", () => {
    const triggers = [{ name: 'trg', timing: 'AFTER', events: ['DELETE'], definition: '', enabled: true }];
    const hostile = 'int NULL) DELETE FROM dbo.audit WHERE 1=1 DECLARE @z TABLE (z int';
    const columns = [
      column('id', 1, { nullable: false, isPrimaryKey: true }),
      column('a', 2, { dataType: hostile }),
      column('b', 3, { dataType: 'nvarchar(max)', baseType: 'nvarchar' }),
      column('c', 4, { dataType: 'numeric(9,3)', baseType: 'numeric', precision: 9, scale: 3 }),
      column('d', 5, { dataType: 'datetimeoffset(3)', baseType: 'datetimeoffset', scale: 3 }),
      column('e', 6, { dataType: '[geo].[pt]', baseType: 'p]t' }),
    ];
    expect(change([{ op: 'delete', key: { id: 1 } }], true, { columns, triggers })).toEqual([
      'DECLARE @out TABLE ([id] [int] NULL, [a] [int] NULL, [b] [nvarchar](max) NULL, [c] [numeric](9,3) NULL,' +
        ' [d] [datetimeoffset](3) NULL, [e] [p]]t] NULL); ' +
        'DELETE FROM [dbo].[t] OUTPUT deleted.* INTO @out WHERE [id] = 1; SELECT * FROM @out;',
    ]);
  });

  it('refuses a key that is missing a column or has extra ones', () => {
    expect(() => change([{ op: 'delete', key: { name: 'a' } }], false)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});
