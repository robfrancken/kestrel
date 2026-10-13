import type { GridColumn } from '@suite/grid';
import { afterEach, describe, expect, it } from 'vitest';
import { shallowRef } from 'vue';

import { applyLayout, createViewSource, layoutKey, type ColumnLayout } from '../composables/columns';
import { eventually, memoryStorage, mountTable, openTable, settle, sqliteRef, type TestApp } from './helpers';

// Column layouts (WP 2.2 item 5, DATA-5, acceptance criterion 8): hide, show, resize, reorder and pin, persisted per
// table in uiState.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const COLUMNS: GridColumn[] = ['a', 'b', 'c'].map((key) => ({
  key,
  name: key,
  typeName: 'text',
  kind: 'text',
}));

describe('applyLayout', () => {
  it('orders, sizes, hides and pins columns, and maps view positions back to the result', () => {
    const layout: ColumnLayout = { order: ['c', 'a', 'b'], widths: { a: 80 }, hidden: ['b'], pinned: ['a'] };
    const { columns, map } = applyLayout(COLUMNS, layout);
    expect(columns.map((c) => c.key)).toEqual(['c', 'a', 'b']);
    expect(map).toEqual([2, 0, 1]);
    expect(columns.find((c) => c.key === 'a')).toMatchObject({ width: 80, pinned: true });
    expect(columns.find((c) => c.key === 'b')?.hidden).toBe(true);
  });

  it('keeps new columns after the known ones', () => {
    const { columns } = applyLayout([...COLUMNS, { ...COLUMNS[0]!, key: 'd', name: 'd' }], {
      order: ['b', 'a'],
      widths: {},
      hidden: [],
      pinned: [],
    });
    expect(columns.map((c) => c.key)).toEqual(['b', 'a', 'c', 'd']);
  });

  it('serves rows in view order', () => {
    const rows = [['a0', 'b0', 'c0']];
    const base = {
      columns: shallowRef(COLUMNS),
      rowCount: shallowRef(1),
      complete: shallowRef(true),
      version: shallowRef(0),
      getRow: (i: number) => rows[i],
      ensureRange: () => Promise.resolve(),
    };
    const laid = applyLayout(COLUMNS, { order: ['c', 'a', 'b'], widths: {}, hidden: [], pinned: [] });
    const view = createViewSource(base, () => laid);
    expect(view.getRow(0)).toEqual(['c0', 'a0', 'b0']);
    expect(view.getRow(0)).toBe(view.getRow(0));
  });

  it('names the uiState key after the connection and table', () => {
    expect(layoutKey(sqliteRef('orders'))).toBe(
      `tableBrowser.columns:${sqliteRef('orders').connectionId}:main..orders`,
    );
  });
});

describe('persistence', () => {
  it('remembers hidden, resized, reordered and pinned columns per table', async () => {
    const storage = memoryStorage();
    app = await mountTable({ storage });
    let c = await openTable(app, sqliteRef('countries'));
    c.columns.onReorder({ order: ['name', 'code'] });
    c.columns.onResize({ column: 'name', width: 222 });
    c.columns.onVisibility({ hidden: ['code'] });
    c.columns.setPinned('name', true);
    await settle();
    const key = layoutKey(sqliteRef('countries'));
    await eventually(async () =>
      expect((await app!.shell.core.client.uiState.get({ key })).value).toEqual({
        order: ['name', 'code'],
        widths: { name: 222 },
        hidden: ['code'],
        pinned: ['name'],
      }),
    );
    app.unmount();
    app = await mountTable({ storage });
    c = await openTable(app, sqliteRef('countries'));
    await eventually(() =>
      expect(
        c.columns.view.value.columns.map((col) => [col.key, col.hidden ?? false, col.pinned ?? false]),
      ).toEqual([
        ['name', false, true],
        ['code', true, false],
      ]),
    );
    c.columns.reset();
    await settle();
    expect(c.columns.view.value.columns.map((col) => col.key)).toEqual(['code', 'name']);
  });
});
