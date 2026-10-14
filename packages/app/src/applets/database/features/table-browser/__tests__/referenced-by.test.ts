import type { FilterCondition, FilterGroup } from '@suite/contracts';
import type { GridMenuItem } from '@suite/grid';
import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  waitFor,
  type TestApp,
} from './helpers';
import type { TableTabController } from '../stores/table-tabs';

// Rows that reference a row (database 1.x §3.1, DATA-13, review focus 5): the grid's Referenced by ▸ submenu and
// the palette command open each referencing table in a new tab, filtered to the rows that point at the selection.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

function referencedBy(c: TableTabController, row: number): GridMenuItem[] {
  const menu = c.editing.contextMenu({ kind: 'cell', row, column: 'id' });
  const submenu = menu.find((item) => item.type === 'submenu' && item.label === 'Referenced by');
  if (!submenu || submenu.type !== 'submenu') throw new Error('no Referenced by submenu');
  return submenu.items;
}

const item = (items: GridMenuItem[], id: string) => {
  const found = items.find((entry) => entry.type === 'item' && entry.id === id);
  if (!found || found.type !== 'item') throw new Error(`no item ${id}`);
  return found;
};

const activeFilters = (a: TestApp): FilterGroup =>
  (a.shell.workspace.activeTab?.payload as { filters: FilterGroup }).filters;

async function customers(a: TestApp): Promise<TableTabController> {
  const c = await openTable(a, sqliteRef('customers'));
  await c.source.value?.ensureRange(0, 10);
  await eventually(() => expect(c.foreignKeys.references.value?.length).toBeGreaterThan(0));
  return c;
}

const idOf = (c: TableTabController, row: number) => c.source.value?.getRow(row)?.[0];

describe('Referenced by in the grid menu', () => {
  it('lists each referencing key and opens orders filtered with eq on one row', async () => {
    app = await mountTable();
    const c = await customers(app);
    c.editing.onSelection({ ranges: [], active: { row: 2, column: 'id' } });
    const items = referencedBy(c, 2);
    const orders = item(items, 'referencedBy.orders_customer_id_fkey');
    expect(orders.label).toBe('orders · customer_id');
    expect(orders.title).toBe('orders_customer_id_fkey');
    expect(orders.disabled).toBeFalsy();
    orders.run();
    await eventually(() => expect(app!.shell.workspace.activeTab?.title).toBe('orders'));
    expect(activeFilters(app).items).toEqual([
      expect.objectContaining({ column: 'customer_id', operator: 'eq', value: idOf(c, 2) }),
    ]);
    expect(app.shell.workspace.tabs.filter((t) => t.type === 'table')).toHaveLength(2);
  });

  it('filters with in on three rows', async () => {
    app = await mountTable();
    const c = await customers(app);
    c.editing.onSelection({
      ranges: [{ rowStart: 1, rowEnd: 4, colStart: 0, colEnd: 1 }],
      active: { row: 1, column: 'id' },
    });
    item(referencedBy(c, 1), 'referencedBy.orders_customer_id_fkey').run();
    await eventually(() => expect(app!.shell.workspace.activeTab?.title).toBe('orders'));
    const [condition] = activeFilters(app).items as FilterCondition[];
    expect(condition).toMatchObject({ column: 'customer_id', operator: 'in' });
    expect(condition?.value).toEqual([idOf(c, 1), idOf(c, 2), idOf(c, 3)]);
  });

  it('is one disabled item with the reason for a new row', async () => {
    app = await mountTable();
    const c = await customers(app);
    const added = c.editing.addRow();
    expect(added).not.toBeNull();
    c.editing.onSelection({ ranges: [], active: { row: added!, column: 'id' } });
    const items = referencedBy(c, added!);
    expect(items).toHaveLength(1);
    expect(item(items, 'referencedBy.blocked')).toMatchObject({
      disabled: true,
      label: 'New rows aren’t referenced yet: commit them first',
    });
  });

  it('a self-reference opens a second employees tab', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('employees'));
    await c.source.value?.ensureRange(0, 10);
    await eventually(() => expect(c.foreignKeys.references.value?.length).toBeGreaterThan(0));
    c.editing.onSelection({ ranges: [], active: { row: 0, column: 'id' } });
    item(referencedBy(c, 0), 'referencedBy.employees_manager_id_fkey').run();
    await eventually(() =>
      expect(
        app!.shell.workspace.tabs.filter((t) => t.type === 'table' && t.title === 'employees'),
      ).toHaveLength(2),
    );
    expect(activeFilters(app).items).toEqual([
      expect.objectContaining({ column: 'manager_id', operator: 'eq', value: idOf(c, 0) }),
    ]);
  });
});

describe('tableBrowser.showReferencedBy', () => {
  it('lists the same choices for the active row and opens one', async () => {
    app = await mountTable();
    const c = await customers(app);
    c.editing.onSelection({ ranges: [], active: { row: 0, column: 'id' } });
    await app.shell.commands.run('tableBrowser.showReferencedBy', undefined, 'api');
    await waitFor('tableBrowser.referencedBy.list');
    const choice = await waitFor('tableBrowser.referencedBy.item.orders_customer_id_fkey');
    expect(choice.textContent).toContain('orders · customer_id');
    choice.click();
    await settle();
    await eventually(() => expect(app!.shell.workspace.activeTab?.title).toBe('orders'));
    expect(byTestId('tableBrowser.referencedBy.list')).toBeNull();
  });
});
