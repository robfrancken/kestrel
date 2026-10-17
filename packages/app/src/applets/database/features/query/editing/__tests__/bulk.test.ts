import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature, type ActiveRowBulk } from '#app/shell/types';
import { mountTestApp, openConnection, CONNECTION_IDS, type TestApp } from '#app/shell/__tests__/harness';
import { mountQuery, settle, until } from '#app/applets/database/features/query/__tests__/helpers';
import feature from '#app/applets/database/features/query/feature';
import catalog from '#app/applets/database/features/query/locales/en.json';
import { fixtureCatalog } from '#app/shell/__tests__/fixtures/everything';
import { emitFromGrid, runResult } from './helpers';

// Bulk edit in an editable query result (database 1.x §4.1, DATA-14): two or more selected rows publish
// `ActiveRow.bulk` through the shared helpers, an aliased key column is still blocked, and a result that can't be
// edited (computed columns, a read-only connection; streaming is the same `canEdit`) publishes none.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const select = (resultId: string, rowStart: number, rowEnd: number, column: string): void =>
  emitFromGrid(resultId, 'selection-change', {
    ranges: [{ rowStart, rowEnd, colStart: 0, colEnd: 2 }],
    active: { row: rowStart, column },
  });

const bulkOf = (target: TestApp): ActiveRowBulk | undefined =>
  target.shell.services.get('activeRow').get()?.bulk;

describe('bulk edit in a query result', () => {
  it('publishes the selected rows; setValues stages one UPDATE per row, undone in one step', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT code AS k, name FROM countries');
    select(resultId, 0, 2, 'name');
    await until(() => bulkOf(app!) !== undefined);
    const bulk = bulkOf(app);
    expect(bulk?.rows).toEqual([0, 1]);
    // The table's key, through its alias, once the result's structure is in.
    await until(() => bulkOf(app!)?.blocked('k') === 'unique');
    expect(bulkOf(app)?.blocked('name')).toBeNull();
    bulkOf(app)?.setValues({ name: 'Bulk name' });
    expect(editing.edits.pending.value).toBe(2);
    await editing.review.start();
    await until(() => editing.review.review.value?.statements.length === 2);
    expect(editing.review.review.value?.statements.every((sql) => /^UPDATE .*countries/s.test(sql))).toBe(
      true,
    );
    editing.review.close();
    editing.edits.undo();
    expect(editing.edits.pending.value).toBe(0);
  });

  it('publishes no bulk for a result that cannot be edited', async () => {
    app = await mountQuery();
    const { resultId, editing } = await runResult(app, 'SELECT upper(name) AS shout FROM countries');
    expect(editing.canEdit.value).toBe(false);
    select(resultId, 0, 3, 'shout');
    await settle();
    expect(app.shell.services.get('activeRow').get()?.resultId).toBe(resultId);
    expect(bulkOf(app)).toBeUndefined();
    expect(editing.contextMenu({ kind: 'cell', row: 0, column: 'shout' })).toEqual([]);
  });

  it('publishes no bulk at the readOnly safe-mode level', async () => {
    app = await mountQuery();
    const info = app.shell.connections.activeInfo;
    if (info) app.shell.connections.opened({ ...info, safety: { ...info.safety, level: 'readOnly' } });
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    expect(editing.hint.value).toBe('readOnly');
    select(resultId, 0, 3, 'name');
    await settle();
    expect(bulkOf(app)).toBeUndefined();
  });
});

describe("the result grid's menu", () => {
  it('has Edit N rows… (with row detail) and Paste as new rows… for an editable result', async () => {
    const show = vi.fn();
    const panel = defineFeature({
      id: 'fake-row-detail',
      commands: [{ id: 'rowDetail.show', title: 'fixture.hello', run: show }],
    });
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: panel, applet: 'database' },
      ],
      catalogs: [catalog, fixtureCatalog],
    });
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const { resultId, editing } = await runResult(app, 'SELECT * FROM countries');
    select(resultId, 0, 3, 'name');
    await settle();
    const menu = editing.contextMenu({ kind: 'gutter', row: 1 });
    const labels = menu.flatMap((item) => (item.type === 'item' ? [[item.id, item.label]] : []));
    expect(labels).toEqual([
      ['row.bulkEdit', 'Edit 3 rows…'],
      ['row.pasteAsNewRows', 'Paste as new rows…'],
    ]);
    const bulkEdit = menu.find((item) => item.type === 'item' && item.id === 'row.bulkEdit');
    if (bulkEdit?.type === 'item') bulkEdit.run();
    await until(() => show.mock.calls.length === 1);
    expect(
      editing.contextMenu({ kind: 'empty' }).map((item) => (item.type === 'item' ? item.id : item.type)),
    ).toEqual(['row.pasteAsNewRows']);
  });
});
