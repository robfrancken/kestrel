import type { ActiveRowBulk } from '#app/shell/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature } from '#app/shell/types';
import { eventually, mountTable, openTable, sqliteRef, type TestApp } from './helpers';

// Bulk edit in a table tab (database 1.x §4.1, DATA-14): two or more selected rows publish `ActiveRow.bulk`; its
// values stage one UPDATE per row, reviewed as exact SQL and undone in one step. Read-only tables publish none.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const rows = (rowStart: number, rowEnd: number) => ({
  ranges: [{ rowStart, rowEnd, colStart: 0, colEnd: 2 }],
  active: { row: rowStart, column: 'id' },
});

const bulkOf = (target: TestApp): ActiveRowBulk | undefined =>
  target.shell.services.get('activeRow').get()?.bulk;

async function published(target: TestApp): Promise<ActiveRowBulk> {
  return eventually(() => {
    const bulk = bulkOf(target);
    if (!bulk) throw new Error('no bulk yet');
    return bulk;
  });
}

describe('bulk edit in a table tab', () => {
  it('publishes the selected rows; setValues stages one UPDATE per row, undone in one step', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection(rows(0, 3));
    const bulk = await published(app);
    expect(bulk.rows).toEqual([0, 1, 2]);
    expect(bulk.skipped).toEqual({ deleted: 0, overLimit: 0 });
    expect(bulk.blocked('id')).toBe('unique');
    expect(bulk.blocked('notes')).toBeNull();
    bulk.setValues({ notes: 'Checked in bulk' });
    expect(c.edits.pending.value).toBe(3);
    await c.review.start();
    await eventually(() => expect(c.review.review.value?.statements).toHaveLength(3));
    const statements = c.review.review.value?.statements ?? [];
    expect(statements.every((sql) => /^UPDATE .*notes.*WHERE/s.test(sql))).toBe(true);
    c.review.close();
    c.editing.undo();
    expect(c.edits.pending.value).toBe(0);
  });

  it('shows the value the rows share once staged', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection(rows(0, 4));
    (await published(app)).setValues({ notes: 'same' });
    await eventually(() => expect(bulkOf(app!)?.valueOf('notes')).toEqual({ same: true, value: 'same' }));
  });

  it('blocks single-column unique keys', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('customers'));
    await eventually(() => expect(c.structure.value).not.toBeNull());
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection(rows(0, 2));
    const bulk = await published(app);
    expect(bulk.blocked('email')).toBe('unique');
    expect(bulk.blocked('full_name')).toBeNull();
  });

  it('leaves rows marked for deletion out and counts them', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    await c.editing.onDeleteRows({ rows: [1] });
    c.editing.onSelection(rows(0, 4));
    const bulk = await published(app);
    expect(bulk.rows).toEqual([0, 2, 3]);
    expect(bulk.skipped.deleted).toBe(1);
  });

  it('fetches selected rows the grid has not loaded before publishing bulk', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.setPageSize(5000);
    await eventually(() => expect(c.result.value?.rowCount).toBe(2000));
    expect(c.source.value?.getRow(1900)).toBeUndefined();
    c.editing.onSelection(rows(1800, 1950));
    const bulk = await published(app);
    expect(bulk.rows).toHaveLength(150);
    expect(c.source.value?.getRow(1900)).toBeDefined();
  });

  it('publishes no bulk for one row or a table that cannot be edited', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection(rows(0, 1));
    expect(app.shell.services.get('activeRow').get()?.rowIndex).toBe(0);
    expect(bulkOf(app)).toBeUndefined();
    const log = await openTable(app, sqliteRef('event_log'));
    await eventually(() => expect(log.notEditable.value).toBe('noKey'));
    await log.source.value?.ensureRange(0, 10);
    log.editing.onSelection(rows(0, 3));
    expect(app.shell.services.get('activeRow').get()?.tabId).toBe(log.tabId);
    expect(bulkOf(app)).toBeUndefined();
  });
});

describe('Edit N rows…', () => {
  it('runs rowDetail.show for two or more rows, and is hidden without the command or with one row', async () => {
    const show = vi.fn();
    const panel = defineFeature({
      id: 'fake-row-detail',
      commands: [{ id: 'rowDetail.show', title: 'fixture.hello', run: show }],
    });
    app = await mountTable({ features: [{ feature: panel, applet: 'database' }] });
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection(rows(0, 3));
    const item = c.editing
      .contextMenu({ kind: 'cell', row: 1, column: 'notes' })
      .find((i) => i.type === 'item' && i.id === 'row.bulkEdit');
    expect(item?.type === 'item' && item.label).toBe('Edit 3 rows…');
    if (item?.type === 'item') item.run();
    await eventually(() => expect(show).toHaveBeenCalled());
    c.editing.onSelection(rows(0, 1));
    const one = c.editing.contextMenu({ kind: 'cell', row: 0, column: 'notes' });
    expect(one.some((i) => i.type === 'item' && i.id === 'row.bulkEdit')).toBe(false);
  });

  it('is absent when row detail is not installed', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection(rows(0, 3));
    const menu = c.editing.contextMenu({ kind: 'gutter', row: 1 });
    expect(menu.some((i) => i.type === 'item' && i.id === 'row.bulkEdit')).toBe(false);
  });
});
