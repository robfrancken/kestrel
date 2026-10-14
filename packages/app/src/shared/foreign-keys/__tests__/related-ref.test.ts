import type { ForeignKeyDef, ObjectRef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { referencedRowTarget, relatedRef } from '../related-ref';

// The table a foreign key names, per engine (database 1.x §3.4, review focus 1), and Open referenced row (DATA-7).

const ref = (database: string | null, schema: string | null, name: string): ObjectRef => ({
  connectionId: 'c1',
  database,
  schema,
  name,
  kind: 'table',
});

const fk = (patch: Partial<ForeignKeyDef>): ForeignKeyDef => ({
  name: 'fk',
  columns: ['customer_id'],
  referencedSchema: null,
  referencedTable: 'customers',
  referencedColumns: ['id'],
  onUpdate: 'noAction',
  onDelete: 'noAction',
  ...patch,
});

const structure = (...foreignKeys: ForeignKeyDef[]): Pick<TableStructure, 'foreignKeys'> => ({ foreignKeys });

describe('relatedRef', () => {
  it('takes the schema on engines with schemas (Postgres)', () => {
    expect(
      relatedRef(ref('shop', 'public', 'orders'), { schema: 'billing', table: 'customers' }, true),
    ).toEqual(ref('shop', 'billing', 'customers'));
    expect(relatedRef(ref('shop', 'public', 'orders'), { schema: null, table: 'customers' }, true)).toEqual(
      ref('shop', 'public', 'customers'),
    );
  });

  it('takes another database on MySQL and MariaDB', () => {
    expect(relatedRef(ref('shop', null, 'orders'), { schema: 'crm', table: 'customers' }, false)).toEqual(
      ref('crm', null, 'customers'),
    );
  });

  it('stays in the same database when the key names none (MySQL, SQLite)', () => {
    expect(relatedRef(ref('shop', null, 'orders'), { schema: null, table: 'customers' }, false)).toEqual(
      ref('shop', null, 'customers'),
    );
    expect(relatedRef(ref('main', null, 'orders'), { schema: null, table: 'customers' }, false)).toEqual(
      ref('main', null, 'customers'),
    );
  });

  it('resolves a referencedBy entry in another MySQL database', () => {
    expect(relatedRef(ref('shop', null, 'customers'), { schema: 'crm', table: 'invoices' }, false)).toEqual(
      ref('crm', null, 'invoices'),
    );
  });

  it('always names a table, whatever it started from, and drops a routine signature', () => {
    const view = { ...ref('shop', 'public', 'orders_view'), kind: 'view' as const, signature: 'x' };
    expect(relatedRef(view, { schema: null, table: 'customers' }, true)).toEqual(
      ref('shop', 'public', 'customers'),
    );
  });
});

describe('referencedRowTarget', () => {
  const twoColumns = structure(
    fk({
      name: 'fk_lines_orders',
      columns: ['order_id', 'region'],
      referencedTable: 'orders',
      referencedColumns: ['id', 'region'],
    }),
  );

  it('filters the referenced table with eq on every column of a multi-column key', () => {
    const target = referencedRowTarget(
      ref('main', null, 'order_lines'),
      twoColumns,
      'region',
      (name) => ({ order_id: 7, region: 'eu' })[name] ?? null,
      false,
    );
    expect(target?.ref).toEqual(ref('main', null, 'orders'));
    expect(target?.filters).toMatchObject({ type: 'group', op: 'and', enabled: true });
    expect(target?.filters.items).toEqual([
      expect.objectContaining({ type: 'condition', column: 'id', operator: 'eq', value: 7, enabled: true }),
      expect.objectContaining({
        type: 'condition',
        column: 'region',
        operator: 'eq',
        value: 'eu',
        enabled: true,
      }),
    ]);
    const ids = [target?.filters.id, ...(target?.filters.items.map((item) => item.id) ?? [])];
    expect(new Set(ids).size).toBe(3);
  });

  it('follows a MySQL key into another database (DATA-7)', () => {
    const target = referencedRowTarget(
      ref('shop', null, 'orders'),
      structure(fk({ referencedSchema: 'crm' })),
      'customer_id',
      () => 42,
      false,
    );
    expect(target?.ref).toEqual(ref('crm', null, 'customers'));
  });

  it('follows nothing from a NULL value or a column outside any key', () => {
    const from = ref('main', null, 'order_lines');
    expect(
      referencedRowTarget(from, twoColumns, 'region', (n) => (n === 'region' ? 'eu' : null), false),
    ).toBeNull();
    expect(referencedRowTarget(from, twoColumns, 'email', () => 'x', false)).toBeNull();
    expect(referencedRowTarget(from, null, 'region', () => 'x', false)).toBeNull();
  });
});
