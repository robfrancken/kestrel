import type { CellValue, EditValue, ObjectRef } from '@suite/contracts';
import type { GridMenuItem } from '@suite/grid';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ActiveRow, ForeignKeyLookup, ForeignKeyOption, RowReference } from '../types';

// Database 1.x §3.3 (WP 10.1): the foreign-key members of the active row, checked by `pnpm typecheck`.

const customers: ObjectRef = {
  connectionId: 'c1',
  database: null,
  schema: 'public',
  name: 'customers',
  kind: 'table',
};

const lookup: ForeignKeyLookup = {
  target: customers,
  columns: ['customer_id'],
  displayColumns: ['full_name', 'email'],
  displayColumn: () => 'full_name',
  setDisplayColumn: () => undefined,
  search: () => Promise.resolve([{ values: { customer_id: 42 }, label: 'Ada Lovelace' }]),
};

const reference: RowReference = {
  table: { ...customers, name: 'orders' },
  constraint: 'orders_customer_id_fkey',
  columns: ['customer_id'],
  count: () => Promise.resolve(12),
  open: () => Promise.resolve(),
};

describe('ActiveRow (database 1.x §3.3)', () => {
  it('lets the owner stage several cells, offer a picker and list referencing tables', async () => {
    const staged: Record<string, EditValue>[] = [];
    const row: ActiveRow = {
      source: 'table',
      tabId: 't1',
      resultId: null,
      columns: [],
      rowIndex: 0,
      values: [],
      editable: true,
      setValues: (values) => staged.push(values),
      foreignKeyLookup: (columnKey) => (columnKey === 'customer_id' ? lookup : null),
      referencedBy: () => [reference],
    };
    row.setValues?.({ tenant_id: 1, customer_id: 42 });
    expect(staged).toEqual([{ tenant_id: 1, customer_id: 42 }]);
    expect(row.foreignKeyLookup?.('note')).toBeNull();
    const options = await row.foreignKeyLookup?.('customer_id')?.search('ada', new AbortController().signal);
    expect(options?.[0]?.label).toBe('Ada Lovelace');
    expect(await row.referencedBy?.()[0]?.count(new AbortController().signal)).toBe(12);

    expectTypeOf<ForeignKeyLookup['search']>().returns.toEqualTypeOf<Promise<ForeignKeyOption[]>>();
    expectTypeOf<ForeignKeyOption>().toEqualTypeOf<{
      values: Record<string, CellValue>;
      label: string | null;
    }>();
    expectTypeOf<RowReference['open']>().returns.toEqualTypeOf<Promise<void>>();
    // Optional, so the result owner and older owners keep compiling without them.
    expectTypeOf<ActiveRow['setValues']>().toEqualTypeOf<
      ((values: Record<string, EditValue>) => void) | undefined
    >();
    expectTypeOf<ActiveRow['foreignKeyLookup']>().toEqualTypeOf<
      ((columnKey: string) => ForeignKeyLookup | null) | undefined
    >();
    expectTypeOf<ActiveRow['referencedBy']>().toEqualTypeOf<(() => readonly RowReference[]) | undefined>();
  });

  it('gives a grid menu item a tooltip (a constraint name)', () => {
    const item: GridMenuItem = {
      type: 'item',
      id: 'referencedBy.0',
      label: 'orders · customer_id',
      title: 'orders_customer_id_fkey',
      run: () => undefined,
    };
    expect(item.type === 'item' && item.title).toBe('orders_customer_id_fkey');
  });
});
