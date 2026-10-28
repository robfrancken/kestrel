import type { ColumnDef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { DEFAULT_CONSTRAINT_INFO } from '../src/dialect';
import { moduleDdl, tableDdl } from '../src/introspect/ddl';

// WP 5.3 plan Task 4.2: a table's DDL written from its structure, batch by batch.

const column = (name: string, ordinal: number, more: Partial<ColumnDef> = {}): ColumnDef => ({
  name,
  ordinal,
  dataType: 'int',
  baseType: 'int',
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
  ...more,
});

const orders: TableStructure = {
  ref: { connectionId: '', database: 'suite_x', schema: 'dbo', name: 'suite_orders', kind: 'table' },
  columns: [
    column('id', 1, { autoIncrement: true, identity: 'byDefault', isPrimaryKey: true }),
    column('customer_id', 2),
    column('qty', 3, { default: '((1))', comment: 'how many' }),
    column('total', 4, { nullable: true, generated: { expression: '[qty]*(2)', stored: true } }),
  ],
  primaryKey: ['id'],
  indexes: [
    {
      name: 'PK_suite_orders',
      columns: [{ name: 'id', expression: null, order: 'asc' }],
      unique: true,
      primary: true,
      method: 'clustered',
      where: null,
    },
    {
      name: 'ix_orders',
      columns: [
        { name: 'customer_id', expression: null, order: 'asc' },
        { name: 'qty', expression: null, order: 'desc' },
      ],
      unique: false,
      primary: false,
      method: 'nonclustered',
      where: null,
    },
  ],
  foreignKeys: [
    {
      name: 'fk_customer',
      columns: ['customer_id'],
      referencedSchema: 'dbo',
      referencedTable: 'suite_customers',
      referencedColumns: ['id'],
      onDelete: 'cascade',
      onUpdate: 'noAction',
    },
  ],
  referencedBy: [],
  checks: [{ name: 'ck_qty', expression: '([qty]>(0))' }],
  uniques: [],
  triggers: [],
  comment: 'Orders',
  info: { [DEFAULT_CONSTRAINT_INFO('qty')]: 'DF_suite_orders_qty' },
  definition: null,
};

describe('tableDdl', () => {
  it('writes the table, then its indexes, keys, checks and comments, each followed by GO', () => {
    expect(tableDdl(orders)).toBe(
      [
        'CREATE TABLE [dbo].[suite_orders] (\n' +
          '    [id] int IDENTITY(1,1) NOT NULL,\n' +
          '    [customer_id] int NOT NULL,\n' +
          '    [qty] int NOT NULL CONSTRAINT [DF_suite_orders_qty] DEFAULT ((1)),\n' +
          '    [total] AS ([qty]*(2)) PERSISTED,\n' +
          '    CONSTRAINT [PK_suite_orders] PRIMARY KEY ([id])\n' +
          ');',
        'CREATE INDEX [ix_orders] ON [dbo].[suite_orders] ([customer_id] ASC, [qty] DESC);',
        'ALTER TABLE [dbo].[suite_orders] ADD CONSTRAINT [fk_customer] FOREIGN KEY ([customer_id]) REFERENCES [dbo].[suite_customers] ([id]) ON DELETE CASCADE ON UPDATE NO ACTION;',
        'ALTER TABLE [dbo].[suite_orders] ADD CONSTRAINT [ck_qty] CHECK ([qty]>(0));',
        "EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'Orders', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'suite_orders';",
        "EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'how many', @level0type = N'SCHEMA', @level0name = N'dbo', @level1type = N'TABLE', @level1name = N'suite_orders', @level2type = N'COLUMN', @level2name = N'qty';",
      ]
        .map((statement) => `${statement}\nGO\n`)
        .join('\n'),
    );
  });
});

describe('moduleDdl', () => {
  it("gives a module's text, and says why a missing one can't be read", () => {
    expect(moduleDdl('CREATE VIEW v AS SELECT 1\n')).toBe('CREATE VIEW v AS SELECT 1\nGO\n');
    expect(() => moduleDdl(null)).toThrow(
      expect.objectContaining({
        code: 'QUERY_ERROR',
        message: "This object's definition can't be read.",
        hint: expect.stringMatching(/WITH ENCRYPTION.*VIEW DEFINITION/) as string,
      }),
    );
  });
});
