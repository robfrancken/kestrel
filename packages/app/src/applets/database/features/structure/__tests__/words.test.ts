import type { ColumnDef, IndexDef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { columnDefault, indexParts, referenceOf } from '../composables/words';

// UI-15 and UI-27 (board NebStructure): what a table's structure shows. A foreign key names what it points at, the
// default says "next number" for a counter, and an index lists its columns, one chip each.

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
  it('names what a single-column foreign key points at', () => {
    expect(referenceOf(column('customer_id'), structure)).toBe('customers.id');
    expect(referenceOf(column('status'), structure)).toBeNull();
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

  it('lists an index’s columns, with desc and expressions', () => {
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
    expect(indexParts(index)).toEqual(['id', 'lower(email) desc']);
  });
});
