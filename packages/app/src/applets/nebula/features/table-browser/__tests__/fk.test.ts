import type { TableStructure } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { foreignKeyTarget } from '../composables/foreign-keys';
import { eventually, mountTable, openTable, sqliteRef, type TestApp } from './helpers';

// Following a foreign key (WP 2.2 item 8, DATA-7, acceptance criterion 5).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const structure = (foreignKeys: TableStructure['foreignKeys']): Pick<TableStructure, 'foreignKeys'> => ({
  foreignKeys,
});

describe('foreignKeyTarget', () => {
  it('filters the referenced table with eq on every column of a multi-column key', () => {
    const target = foreignKeyTarget(
      sqliteRef('order_lines'),
      structure([
        {
          name: 'fk_lines_orders',
          columns: ['order_id', 'region'],
          referencedSchema: null,
          referencedTable: 'orders',
          referencedColumns: ['id', 'region'],
          onUpdate: 'noAction',
          onDelete: 'noAction',
        },
      ]),
      'region',
      (name) => ({ order_id: 7, region: 'eu' })[name] ?? null,
    );
    expect(target?.ref).toEqual(sqliteRef('orders'));
    expect(target?.filters.items).toEqual([
      expect.objectContaining({ column: 'id', operator: 'eq', value: 7 }),
      expect.objectContaining({ column: 'region', operator: 'eq', value: 'eu' }),
    ]);
  });

  it('follows nothing from a NULL cell or a column outside any key', () => {
    const fk = structure([
      {
        name: 'fk',
        columns: ['country_code'],
        referencedSchema: 'public',
        referencedTable: 'countries',
        referencedColumns: ['code'],
        onUpdate: 'noAction',
        onDelete: 'noAction',
      },
    ]);
    expect(foreignKeyTarget(sqliteRef('customers'), fk, 'country_code', () => null)).toBeNull();
    expect(foreignKeyTarget(sqliteRef('customers'), fk, 'email', () => 'x')).toBeNull();
  });
});

describe('follow-fk', () => {
  it('opens the referenced row in a new tab', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('customers'));
    await c.source.value?.ensureRange(0, 5);
    await eventually(() => expect(c.structure.value).not.toBeNull());
    const index = c.result.value?.columns.findIndex((col) => col.name === 'country_code') ?? -1;
    const code = c.source.value?.getRow(0)?.[index];
    await c.editing.onFollowFk({ row: 0, column: 'country_code' });
    await eventually(() => expect(app!.shell.workspace.activeTab?.title).toBe('countries'));
    const payload = app.shell.workspace.activeTab?.payload as { filters: { items: unknown[] } };
    expect(payload.filters.items).toEqual([
      expect.objectContaining({ column: 'code', operator: 'eq', value: code }),
    ]);
    expect(app.shell.workspace.tabs.filter((t) => t.type === 'table')).toHaveLength(2);
  });
});
