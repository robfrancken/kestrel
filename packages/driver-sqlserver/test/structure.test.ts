import type {
  ColumnDef,
  ColumnDefinition,
  ObjectRef,
  StructureOperation,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createSqlserverDialect, DEFAULT_CONSTRAINT_INFO } from '../src/dialect';

// WP 5.3 plan §2.9: structure changes as T-SQL, one batch per statement.

const dialect = createSqlserverDialect();
const ref: ObjectRef = { connectionId: '', database: null, schema: 'dbo', name: 't', kind: 'table' };
const definition = (name: string, more: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  dataType: 'int',
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...more,
});
const columnDef = (name: string, more: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  ordinal: 1,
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
const current = (more: Partial<TableStructure> = {}): TableStructure => ({
  ref,
  columns: [columnDef('qty', { nullable: false, default: '((0))', comment: 'how many' })],
  primaryKey: ['id'],
  indexes: [
    {
      name: 'PK__t__3213E83F',
      columns: [{ name: 'id', expression: null, order: 'asc' }],
      unique: true,
      primary: true,
      method: 'CLUSTERED',
      where: null,
    },
  ],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: { [DEFAULT_CONSTRAINT_INFO('qty')]: 'DF__t__qty__5EBF139D' },
  definition: null,
  ...more,
});
const alter = async (
  change: Extract<StructureOperation, { kind: 'alterTable' }>['changes'][number],
  now = current(),
) => dialect.structure({ kind: 'alterTable', ref, changes: [change] }, now);

describe('structure', () => {
  it('creates a table with named defaults, an identity, its keys and comments', async () => {
    const result = await dialect.structure(
      {
        kind: 'createTable',
        table: {
          database: null,
          schema: 'dbo',
          name: 'orders',
          columns: [
            definition('id', { nullable: false, autoIncrement: true }),
            definition('qty', {
              nullable: false,
              default: { kind: 'literal', value: 0 },
              comment: 'how many',
            }),
          ],
          primaryKey: ['id'],
          indexes: [{ name: null, columns: [{ name: 'qty', order: 'desc' }], unique: false }],
          foreignKeys: [
            {
              name: 'fk_c',
              columns: ['id'],
              referencedSchema: 'dbo',
              referencedTable: 'c',
              referencedColumns: ['id'],
              onUpdate: 'noAction',
              onDelete: 'cascade',
            },
          ],
          checks: [{ name: 'ck_qty', expression: '[qty] >= 0' }],
          uniques: [],
          comment: "Orders' table",
          options: {},
        },
      },
      null,
    );
    expect(result.transactional).toBe(true);
    expect(result.statements).toEqual([
      'CREATE TABLE [dbo].[orders] (\n' +
        '    [id] int IDENTITY(1,1) NOT NULL,\n' +
        '    [qty] int NOT NULL CONSTRAINT [DF_orders_qty] DEFAULT (0),\n' +
        '    CONSTRAINT [PK_orders] PRIMARY KEY ([id]),\n' +
        '    CONSTRAINT [ck_qty] CHECK ([qty] >= 0),\n' +
        '    CONSTRAINT [fk_c] FOREIGN KEY ([id]) REFERENCES [dbo].[c] ([id]) ON DELETE CASCADE ON UPDATE NO ACTION\n' +
        ')',
      'CREATE INDEX [IX_orders_qty] ON [dbo].[orders] ([qty] DESC)',
      "EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Orders'' table', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'orders'",
      "EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'how many', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'orders', @level2type = N'COLUMN', @level2name = N'qty'",
    ]);
  });

  it('restates NOT NULL when it changes a column, and replaces its default by name', async () => {
    expect(
      (
        await alter({
          kind: 'alterColumn',
          name: 'qty',
          column: definition('qty', {
            dataType: 'bigint',
            nullable: false,
            default: { kind: 'literal', value: 1 },
            comment: 'how many',
          }),
        })
      ).statements,
    ).toEqual([
      'ALTER TABLE [dbo].[t] DROP CONSTRAINT [DF__t__qty__5EBF139D]',
      'ALTER TABLE [dbo].[t] ALTER COLUMN [qty] bigint NOT NULL',
      'ALTER TABLE [dbo].[t] ADD CONSTRAINT [DF_t_qty] DEFAULT (1) FOR [qty]',
    ]);
  });

  it('leaves a default that only differs in its parentheses', async () => {
    expect(
      (
        await alter({
          kind: 'alterColumn',
          name: 'qty',
          column: definition('qty', {
            nullable: false,
            default: { kind: 'literal', value: 0 },
            comment: 'how many',
          }),
        })
      ).statements,
    ).toEqual([]);
  });

  it("drops a column's default constraint before the column", async () => {
    expect((await alter({ kind: 'dropColumn', name: 'qty' })).statements).toEqual([
      'ALTER TABLE [dbo].[t] DROP CONSTRAINT [DF__t__qty__5EBF139D]',
      'ALTER TABLE [dbo].[t] DROP COLUMN [qty]',
    ]);
  });

  it('renames with sp_rename, the new name unquoted', async () => {
    expect((await alter({ kind: 'renameColumn', name: "q'ty", newName: 'amount' })).statements).toEqual([
      "EXEC sys.sp_rename N'[dbo].[t].[q''ty]', N'amount', N'COLUMN'",
    ]);
    expect(
      (
        await dialect.structure(
          { kind: 'renameObject', ref: { ...ref, database: 'shop' }, newName: 'orders' },
          null,
        )
      ).statements,
    ).toEqual(["EXEC [shop].sys.sp_rename N'[dbo].[t]', N'orders', N'OBJECT'"]);
  });

  it('adds, updates or drops a comment from the one there is now', async () => {
    const comment = async (now: string | null, next: string | null) =>
      (await alter({ kind: 'setComment', comment: next }, current({ comment: now }))).statements[0]?.split(
        ' @',
      )[0];
    expect(await comment(null, 'x')).toBe('EXEC sys.sp_addextendedproperty');
    expect(await comment('x', 'y')).toBe('EXEC sys.sp_updateextendedproperty');
    expect(await comment('x', null)).toBe('EXEC sys.sp_dropextendedproperty');
    expect((await alter({ kind: 'setComment', comment: 'x' }, current({ comment: 'x' }))).statements).toEqual(
      [],
    );
  });

  it('replaces the primary key by its constraint name', async () => {
    expect((await alter({ kind: 'setPrimaryKey', columns: ['id', 'qty'] })).statements).toEqual([
      'ALTER TABLE [dbo].[t] DROP CONSTRAINT [PK__t__3213E83F]',
      'ALTER TABLE [dbo].[t] ADD CONSTRAINT [PK_t] PRIMARY KEY ([id], [qty])',
    ]);
  });

  it('writes the generic types as the core sends them', async () => {
    const added = async (dataType: string) =>
      (await alter({ kind: 'addColumn', column: definition('c', { dataType }) })).statements[0];
    expect(await added('boolean')).toBe('ALTER TABLE [dbo].[t] ADD [c] bit NULL');
    expect(await added('text')).toBe('ALTER TABLE [dbo].[t] ADD [c] nvarchar(max) NULL');
    expect(await added('timestamp')).toBe('ALTER TABLE [dbo].[t] ADD [c] datetime2 NULL');
    expect(await added('uuid')).toBe('ALTER TABLE [dbo].[t] ADD [c] uniqueidentifier NULL');
    expect(await added('varchar(100)')).toBe('ALTER TABLE [dbo].[t] ADD [c] varchar(100) NULL');
    expect(
      (
        await alter({
          kind: 'addColumn',
          column: definition('flag', { dataType: 'boolean', default: { kind: 'literal', value: true } }),
        })
      ).statements,
    ).toEqual(['ALTER TABLE [dbo].[t] ADD [flag] bit NULL CONSTRAINT [DF_t_flag] DEFAULT (1)']);
  });

  it("refuses what SQL Server can't do, and runs database changes outside a transaction", async () => {
    await expect(
      alter({ kind: 'addIndex', index: { name: 'i', columns: [{ expression: 'lower(a)' }], unique: false } }),
    ).rejects.toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    expect(() =>
      dialect.structure({ kind: 'truncateTable', ref, restartIdentity: true, cascade: true }, null),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    expect(await dialect.structure({ kind: 'createDatabase', name: 'n]ew', options: {} }, null)).toEqual({
      statements: ['CREATE DATABASE [n]]ew]'],
      warnings: [],
      transactional: false,
    });
    expect(
      (
        await dialect.structure(
          { kind: 'dropObject', ref: { ...ref, kind: 'procedure', name: 'p' }, cascade: false },
          null,
        )
      ).statements,
    ).toEqual(['DROP PROCEDURE [dbo].[p]']);
  });
});
