import type { CellValue, EditValue, ObjectRef } from '@suite/contracts';
import type { GridMenuItem } from '@suite/grid';
import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ActiveRow, ActiveRowBulk, ForeignKeyLookup, ForeignKeyOption, RowReference } from '../types';

// Database 1.x §3.3 (WP 10.1) and §4.2 (WP 10.2): the foreign-key and bulk members of the active row, checked by
// `pnpm typecheck`.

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

describe('ActiveRow.bulk (database 1.x §4.2)', () => {
  it('edits the selected rows together: mixed values, unique columns and one undo step', () => {
    const staged: Record<string, EditValue>[] = [];
    const bulk: ActiveRowBulk = {
      rows: [0, 1, 2, 5],
      skipped: { deleted: 2, overLimit: 0 },
      valueOf: (columnKey) => (columnKey === 'status' ? { same: true, value: 'paid' } : { same: false }),
      blocked: (columnKey) => (columnKey === 'id' ? 'unique' : null),
      setValues: (values) => staged.push(values),
    };
    const row: ActiveRow = {
      source: 'result',
      tabId: 't1',
      resultId: 'r1',
      columns: [],
      rowIndex: 5,
      values: [],
      editable: true,
      bulk,
    };
    row.bulk?.setValues({ status: 'sent', note: null });
    expect(staged).toEqual([{ status: 'sent', note: null }]);
    expect(row.bulk?.valueOf('status')).toEqual({ same: true, value: 'paid' });
    expect(row.bulk?.valueOf('note')).toEqual({ same: false });
    expect(row.bulk?.blocked('id')).toBe('unique');
    expect(row.bulk?.blocked('status')).toBeNull();

    expectTypeOf<ActiveRowBulk['valueOf']>().returns.toEqualTypeOf<
      { same: true; value: CellValue } | { same: false }
    >();
    expectTypeOf<ActiveRowBulk['blocked']>().returns.toEqualTypeOf<'unique' | null>();
    expectTypeOf<ActiveRowBulk['rows']>().toEqualTypeOf<readonly number[]>();
    expectTypeOf<ActiveRowBulk['skipped']>().toEqualTypeOf<{ deleted: number; overLimit: number }>();
    expectTypeOf<ActiveRowBulk['setValues']>().toEqualTypeOf<(values: Record<string, EditValue>) => void>();
    // Optional: one selected row, or a grid that can't be edited, publishes none.
    expectTypeOf<ActiveRow['bulk']>().toEqualTypeOf<ActiveRowBulk | undefined>();
  });

  it('keeps the rows read-only for the panel', () => {
    const bulk: ActiveRowBulk = {
      rows: [3, 4],
      skipped: { deleted: 0, overLimit: 2_000 },
      valueOf: () => ({ same: false }),
      blocked: () => null,
      setValues: () => undefined,
    };
    // @ts-expect-error rows are the owner's: the panel can't replace them
    bulk.rows = [];
    expect(bulk.skipped.overLimit).toBe(2_000);
  });
});
