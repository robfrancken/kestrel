import type { ColumnDef, IndexDef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { columnDefault, columnType, indexColumns, referencedBy } from '../composables/words';

// UI-15 (board NebStructure): a table's structure read in words. A column's type names its key or what it points
// at, the default says "next number" for a counter, and the tables that point here form one sentence.

const t = (key: string, params?: Record<string, unknown>): string =>
  params ? `${key}(${Object.values(params).join('|')})` : key;

function column(name: string, more: Partial<ColumnDef> = {}): ColumnDef {
  return {
    name,
    dataType: 'bigint',
    nullable: false,
    default: null,
    isPrimaryKey: false,
    autoIncrement: false,
    identity: null,
    comment: null,
    collation: null,
    generated: null,
    ...more,
  } as ColumnDef;
}

const structure = {
  ref: { connectionId: 'c', database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
  columns: [],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [
    {
      name: 'orders_customer_fk',
      columns: ['customer_id'],
      referencedSchema: 'public',
      referencedTable: 'customers',
      referencedColumns: ['id'],
      onUpdate: 'noAction',
      onDelete: 'cascade',
    },
  ],
  referencedBy: [
    { schema: 'public', table: 'order_items', name: 'items_fk', columns: ['order_id'] },
    { schema: 'public', table: 'refunds', name: 'refunds_fk', columns: ['order_id'] },
  ],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
} as unknown as TableStructure;

describe('a structure in words', () => {
  it('names the primary key and what a foreign key points at', () => {
    expect(columnType(column('id', { isPrimaryKey: true }), structure, t)).toBe(
      'structure.words.primaryKey(bigint)',
    );
    expect(columnType(column('customer_id'), structure, t)).toBe(
      'structure.words.references(bigint|customers.id)',
    );
    expect(columnType(column('status', { dataType: 'varchar(20)' }), structure, t)).toBe('varchar(20)');
  });

  it('says a counter counts and a generated column how it is worked out', () => {
    expect(columnDefault(column('id', { autoIncrement: true }), t)).toBe('structure.words.nextNumber');
    expect(columnDefault(column('id', { identity: 'always' }), t)).toBe('structure.words.nextNumber');
    expect(columnDefault(column('total', { default: '0' }), t)).toBe('0');
    expect(columnDefault(column('note'), t)).toBe('');
    expect(columnDefault(column('sum', { generated: { expression: 'a + b', stored: true } }), t)).toBe(
      'structure.columns.generatedStored(a + b)',
    );
  });

  it('lists an index’s columns, and says when it is unique', () => {
    const index: IndexDef = {
      name: 'orders_pkey',
      columns: [
        { name: 'id', expression: null, order: null },
        { name: null, expression: 'lower(email)', order: 'desc' },
      ],
      unique: true,
      primary: true,
      method: null,
      where: null,
    };
    expect(indexColumns(index, t, 'en')).toBe('structure.words.unique(id and lower(email) desc)');
    expect(indexColumns({ ...index, unique: false, columns: index.columns.slice(0, 1) }, t, 'en')).toBe('id');
  });

  it('puts the tables that point here in one sentence', () => {
    expect(referencedBy(structure, t, 'en')).toBe(
      'structure.words.referencedBy(order_items.order_id and refunds.order_id)',
    );
    expect(referencedBy({ ...structure, referencedBy: [] }, t, 'en')).toBe(
      'structure.words.referencedByNone',
    );
    expect(referencedBy({ ...structure, referencedBy: structure.referencedBy.slice(1) }, t, 'en')).toBe(
      'structure.words.referencedByOne(refunds.order_id)',
    );
  });
});
