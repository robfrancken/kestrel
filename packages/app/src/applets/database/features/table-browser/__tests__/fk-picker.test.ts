import type { ForeignKeyDef, TableStructure } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  useLayoutStub,
  type TestApp,
} from './helpers';

// The picker in a table tab (database 1.x §3.1, DATA-12, review focus 3): editing a foreign-key cell opens it, a pick
// stages every column of the key as one undo step, the review shows exactly one UPDATE, and a key with a generated
// column keeps the plain editor. The active row offers the same lookups to row detail.

useLayoutStub();
let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const viewport = () => document.querySelector<HTMLElement>('[data-testid="grid.viewport"]')!;
const cell = (row: number, column: string) =>
  document.querySelector<HTMLElement>(`[data-row="${row}"] [role="gridcell"][data-column="${column}"]`);

/** Starts editing a cell from the keyboard; on a busy machine the first grid can still be settling, so it retries. */
async function editCell(row: number, column: string, opens = 'foreignKeys.picker'): Promise<void> {
  await eventually(async () => {
    if (!byTestId(opens)) {
      const target = cell(row, column);
      if (!target) throw new Error(`no cell ${row}:${column}`);
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
      window.dispatchEvent(new PointerEvent('pointerup'));
      viewport().focus();
      await settle();
      viewport().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      );
      await settle();
    }
    expect(byTestId(opens)).not.toBeNull();
  }, 15_000);
}

const input = () => byTestId('foreignKeys.picker.input') as HTMLInputElement | null;

async function type(value: string): Promise<void> {
  const field = input()!;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

function press(key: string): void {
  input()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

// Driving the real grid and the mock core takes a few seconds; on a busy machine much longer.
const GRID_TEST_MS = 60_000;

describe('the picker in the grid', () => {
  it(
    'picks a customer by name with the keyboard; the review shows one UPDATE',
    async () => {
      app = await mountTable();
      const customers = await app.shell.core.client.table.page({
        ref: sqliteRef('customers'),
        filters: null,
        sort: [{ column: 'id', direction: 'asc' }],
        offset: 7,
        limit: 1,
        columns: ['id', 'full_name'],
      });
      const [id, name] = customers.rows[0] as [number, string];
      const c = await openTable(app, sqliteRef('orders'));
      await eventually(() => expect(c.foreignKeys.pickerColumns.value.has('customer_id')).toBe(true));
      // A column layout that loads late gives the grid a new source, which closes an open editor (as it should):
      // open it again and type again until the search shows the customer.
      await eventually(async () => {
        await editCell(0, 'customer_id');
        expect(byTestId('grid.editor.input')).toBeNull();
        if (input()?.value !== name) await type(name);
        await eventually(
          () => expect(byTestId('foreignKeys.picker.option.0')?.textContent).toContain(name),
          5_000,
        );
      }, 40_000);
      press('Enter');
      await settle();
      expect(byTestId('foreignKeys.picker')).toBeNull();
      expect(c.edits.staged(0, 'customer_id')).toBe(id);
      await c.review.start();
      await eventually(() => expect(c.review.review.value).not.toBeNull());
      const statements = c.review.review.value?.statements ?? [];
      expect(statements).toHaveLength(1);
      expect(statements[0]).toMatch(/^UPDATE/);
      await settle();
      c.review.close();
    },
    GRID_TEST_MS,
  );

  it(
    'Escape keeps the cell as it was',
    async () => {
      app = await mountTable();
      const c = await openTable(app, sqliteRef('orders'));
      await eventually(() => expect(c.foreignKeys.pickerColumns.value.has('customer_id')).toBe(true));
      await editCell(0, 'customer_id');
      press('Escape');
      await settle();
      expect(byTestId('foreignKeys.picker')).toBeNull();
      expect(c.edits.pending.value).toBe(0);
    },
    GRID_TEST_MS,
  );

  it(
    'typed text that isn’t a key value is refused like the plain editor',
    async () => {
      app = await mountTable();
      const c = await openTable(app, sqliteRef('orders'));
      await eventually(() => expect(c.foreignKeys.pickerColumns.value.has('customer_id')).toBe(true));
      await editCell(0, 'customer_id');
      await type('abc');
      press('Enter');
      await settle();
      expect(byTestId('foreignKeys.picker.invalid')?.textContent).toContain('Enter a number');
      expect(c.edits.pending.value).toBe(0);
    },
    GRID_TEST_MS,
  );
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

describe('composite and generated keys', () => {
  it('stages every column of a composite key as one undo step', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await eventually(() => expect(c.structure.value).not.toBeNull());
    const structure = c.structure.value as TableStructure;
    c.structure.value = {
      ...structure,
      foreignKeys: [
        fk({
          name: 'fk_customer_currency',
          columns: ['customer_id', 'currency'],
          referencedColumns: ['id', 'email'],
        }),
      ],
    };
    await eventually(() =>
      expect(c.foreignKeys.pickerColumns.value).toEqual(new Set(['customer_id', 'currency'])),
    );
    const lookup = c.foreignKeys.lookup('currency');
    expect(lookup?.columns).toEqual(['customer_id', 'currency']);
    c.foreignKeys.pick(0, lookup!, { values: { customer_id: 3, currency: 'EUR' }, label: null });
    expect(c.edits.staged(0, 'customer_id')).toBe(3);
    expect(c.edits.staged(0, 'currency')).toBe('EUR');
    c.editing.undo();
    expect(c.edits.pending.value).toBe(0);
    expect(c.edits.staged(0, 'customer_id')).toBeUndefined();
  });

  it('a key with a generated column keeps the plain editor', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await eventually(() => expect(c.structure.value).not.toBeNull());
    const structure = c.structure.value as TableStructure;
    c.structure.value = {
      ...structure,
      columns: structure.columns.map((column) =>
        column.name === 'currency' ? { ...column, generated: { expression: "'NZD'", stored: true } } : column,
      ),
      foreignKeys: [
        fk({
          name: 'fk_customer_currency',
          columns: ['customer_id', 'currency'],
          referencedColumns: ['id', 'email'],
        }),
        fk({ name: 'fk_status', columns: ['status'], referencedColumns: ['email'] }),
      ],
    };
    // Once the lookups are loaded, the key without a generated column has its picker and the other hasn't.
    await eventually(() => expect(c.foreignKeys.pickerColumns.value).toEqual(new Set(['status'])));
    expect(c.foreignKeys.lookup('customer_id')).toBeNull();
    expect(c.foreignKeys.lookup('currency')).toBeNull();
  });
});

describe('the active row', () => {
  it('offers setValues, the lookups and the rows that reference it', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await eventually(() => expect(c.foreignKeys.pickerColumns.value.has('customer_id')).toBe(true));
    await c.source.value?.ensureRange(0, 5);
    c.editing.onSelection({ ranges: [], active: { row: 1, column: 'status' } });
    const row = app.shell.services.get('activeRow').get();
    expect(row?.foreignKeyLookup?.('customer_id')?.target.name).toBe('customers');
    expect(row?.foreignKeyLookup?.('status')).toBeNull();
    row?.setValues?.({ customer_id: 4 });
    expect(c.edits.staged(1, 'customer_id')).toBe(4);
    await eventually(() => expect(c.foreignKeys.references.value).not.toBeNull());
    const references = app.shell.services.get('activeRow').get()?.referencedBy?.() ?? [];
    expect(references.map((r) => r.table.name)).toEqual(
      (c.structure.value?.referencedBy ?? []).map((entry) => entry.table),
    );
  });
});
