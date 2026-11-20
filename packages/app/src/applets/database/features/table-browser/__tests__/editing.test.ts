import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature } from '#app/shell/types';
import {
  byTestId,
  click,
  CONNECTION_IDS,
  eventually,
  mountTable,
  openTable,
  settle,
  sqliteRef,
  text,
  waitFor,
  type TestApp,
} from './helpers';
import { inert } from '#app/shell/__tests__/tooltip';

// Editing the table (WP 2.2 items 6, 7, 11, 12; acceptance criteria 3 and 4): grid events into staged edits, review
// and commit, editability, closing with pending changes, commands, keys, menus and the active row.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const key = (k: string, extra: KeyboardEventInit = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};
/** Mod is Ctrl in happy-dom (its user agent isn't a Mac). */
const mod = (letter: string, extra: KeyboardEventInit = {}): void =>
  key(letter, { code: `Key${letter.toUpperCase()}`, ctrlKey: true, ...extra });

describe('staging from grid events', () => {
  it('stages edits, NULL, inserts, duplicates, deletes and paste, with undo and redo', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    expect(c.notEditable.value).toBeNull();
    c.editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    c.editing.onSetNull({ cells: [{ row: 1, column: 'name' }] });
    c.editing.onInsertRow({ after: 0 });
    c.editing.onSelection({
      ranges: [{ rowStart: 2, rowEnd: 3, colStart: 0, colEnd: 2 }],
      active: { row: 2, column: 'code' },
    });
    await c.editing.duplicateSelected();
    await c.editing.onDeleteRows({ rows: [3] });
    await c.editing.onPaste({ anchor: { row: 4, column: 'name' }, matrix: [['Pasted']] });
    expect(c.edits.pending.value).toBe(6);
    await settle();
    expect(text('tableBrowser.toolbar.pending')).toBe('6 unsaved changes');
    c.editing.undo();
    expect(c.edits.pending.value).toBe(5);
    c.editing.redo();
    expect(c.edits.pending.value).toBe(6);
  });

  it('reviews the exact SQL, commits it, refreshes the rows and discards', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    const code = c.source.value?.getRow(0)?.[0];
    c.editing.onEdit({ row: 0, column: 'name', value: 'Committed name' });
    await settle();
    await click('tableBrowser.changes.action');
    await waitFor('edits.review');
    await eventually(() => expect(c.review.review.value?.statements[0]).toMatch(/^UPDATE/));
    expect(byTestId('edits.review.commit')?.textContent).toContain('Save 1 change');
    // UI-4b: the change in words, the SQL folded behind "Show the SQL that runs".
    expect(text('edits.review.change')).toContain('name');
    expect(text('edits.review.change')).toContain('→ Committed name');
    expect(byTestId('edits.review.sql')).toBeNull();
    expect(text('edits.review.sqlFold.toggle')).toBe('Show the SQL that runs');
    await click('edits.review.commit');
    await eventually(() => expect(c.edits.pending.value).toBe(0));
    await eventually(async () => {
      await c.source.value?.ensureRange(0, 5);
      expect(c.source.value?.getRow(0)).toEqual([code, 'Committed name']);
    });
    c.editing.onEdit({ row: 1, column: 'name', value: 'gone' });
    await settle();
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    expect(byTestId('tableBrowser.changes.undo')?.textContent?.trim()).toBe('Undo');
    await click('tableBrowser.changes.undo');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Undo 1 change', destructive: true }),
    );
    expect(c.edits.pending.value).toBe(1);
    confirm.mockResolvedValueOnce(true);
    await click('tableBrowser.changes.undo');
    expect(c.edits.pending.value).toBe(0);
  });

  it('keeps staged edits and shows the error when the commit fails', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    const taken = c.source.value?.getRow(1)?.[0] ?? null;
    const added = c.edits.insert();
    c.editing.onEdit({ row: added, column: 'code', value: taken });
    c.editing.onEdit({ row: added, column: 'name', value: 'Duplicate' });
    await c.review.start();
    await c.review.commit();
    await waitFor('shared.errorBlock');
    expect(c.edits.pending.value).toBe(1);
  });

  it('commits with Mod+S and adds a row with Mod+I; Mod+Z undoes in the grid', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    mod('i');
    await settle();
    expect(c.edits.state.value.inserted).toHaveLength(1);
    (await waitFor('tableBrowser.grid')).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, bubbles: true }),
    );
    expect(c.edits.pending.value).toBe(0);
    (await waitFor('tableBrowser.grid')).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey: true, shiftKey: true, bubbles: true }),
    );
    expect(c.edits.pending.value).toBe(1);
    mod('s');
    await waitFor('edits.review');
    expect(c.review.open.value).toBe(true);
  });

  it('runs tableBrowser.discard, refresh and toggleFilters as commands', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    c.editing.onInsertRow({ after: null });
    vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    await app.shell.commands.run('tableBrowser.discard', undefined, 'api');
    expect(c.edits.pending.value).toBe(0);
    mod('f');
    await settle();
    expect(c.payload.value.filtersOpen).toBe(true);
    const before = c.result.value?.resultId;
    key('F5', { code: 'F5' });
    await eventually(() => expect(c.result.value?.resultId).not.toBe(before));
  });
});

describe('review fixes', () => {
  it("stops publishing the previous page's row when the page changes", async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection({ ranges: [], active: { row: 5, column: 'id' } });
    const before = app.shell.services.get('activeRow').get();
    expect(before?.resultId).toBe(c.result.value?.resultId);
    await c.setPage(1);
    await eventually(() => expect(c.page.value).toBe(1));
    const after = app.shell.services.get('activeRow').get();
    expect(after === null || after.resultId === c.result.value?.resultId).toBe(true);
  });

  it('ignores edits while a page is loading', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 5);
    const loading = c.refresh();
    c.editing.onEdit({ row: 0, column: 'name', value: 'lost?' });
    expect(c.edits.pending.value).toBe(0);
    await loading;
  });

  it('deletes, duplicates and pastes rows the grid has not fetched yet', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('orders'));
    await c.setPageSize(5000);
    await eventually(() => expect(c.result.value?.rowCount).toBe(2000));
    await c.editing.onDeleteRows({ rows: [1500] });
    expect(c.edits.pending.value).toBe(1);
    c.editing.onSelection({
      ranges: [{ rowStart: 1800, rowEnd: 1802, colStart: 0, colEnd: 1 }],
      active: null,
    });
    await c.editing.duplicateSelected();
    expect(c.edits.state.value.inserted).toHaveLength(2);
  });
});

describe('editability', () => {
  it('makes a table without a key read-only and says why', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('event_log'));
    await eventually(() => expect(c.notEditable.value).toBe('noKey'));
    await waitFor('tableBrowser.banner.noKey');
    expect(inert('tableBrowser.toolbar.addRow')).toBe(true);
    c.editing.onEdit({ row: 0, column: 'id', value: 1 });
    expect(c.edits.pending.value).toBe(0);
  });

  it('disables editing at the readOnly safe-mode level, with a tooltip', async () => {
    app = await mountTable();
    // The shell sets safety.level from the open connection: give it a read-only one.
    const info = app.shell.connections.activeInfo;
    if (info) app.shell.connections.opened({ ...info, safety: { ...info.safety, level: 'readOnly' } });
    const c = await openTable(app, sqliteRef('countries'));
    await eventually(() => expect(c.notEditable.value).toBe('readOnly'));
    await settle();
    expect(inert('tableBrowser.toolbar.addRow')).toBe(true);
    expect(byTestId('tableBrowser.readOnly')?.getAttribute('title')).toBe(
      "Safe mode is read-only for this connection, so rows can't be edited.",
    );
  });

  // WP 5.5 PR 6 (plan §2.12): an engine that runs updates and deletes later (ClickHouse) offers no row edits at all.
  it('hides Add row, Duplicate and Delete on an engine without row edits, and says why', async () => {
    app = await mountTable();
    const info = app.shell.connections.activeInfo;
    if (info)
      app.shell.connections.opened({ ...info, capabilities: { ...info.capabilities, rowEdits: false } });
    const c = await openTable(app, sqliteRef('countries'));
    await eventually(() => expect(c.notEditable.value).toBe('asyncMutations'));
    await waitFor('tableBrowser.banner.asyncMutations');
    expect(text('tableBrowser.banner.asyncMutations')).toContain('background mutations');
    for (const id of ['addRow', 'duplicate', 'delete'])
      expect(byTestId(`tableBrowser.toolbar.${id}`), id).toBeNull();
    c.editing.onEdit({ row: 0, column: 'name', value: 'Renamed' });
    expect(c.edits.pending.value).toBe(0);
  });
});

describe('closing with pending changes', () => {
  it('asks to commit, discard or cancel', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    const tabId = c.tabId;
    c.editing.onInsertRow({ after: null });
    const closing = app.shell.tabs.close(tabId);
    await waitFor('tableBrowser.pending');
    await click('tableBrowser.pending.cancel');
    expect(await closing).toBe(false);
    const again = app.shell.tabs.close(tabId);
    await click('tableBrowser.pending.commit');
    expect(await again).toBe(false);
    await waitFor('edits.review');
    c.review.close();
    const third = app.shell.tabs.close(tabId);
    await click('tableBrowser.pending.discard');
    expect(await third).toBe(true);
    expect(app.shell.workspace.tabs.find((t) => t.id === tabId)).toBeUndefined();
  });
});

describe('the review dialog (hunt 5 F13)', () => {
  it('opens with focus on Keep editing, so Enter never throws the changes away', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    c.editing.onInsertRow({ after: null });
    void c.review.start();
    await waitFor('edits.review');
    await eventually(() =>
      expect(document.activeElement?.getAttribute('data-testid')).toBe('edits.review.cancel'),
    );
  });

  it('and the question on closing with pending changes opens on Cancel, not Discard', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    c.editing.onInsertRow({ after: null });
    const closing = app.shell.tabs.close(c.tabId);
    await waitFor('tableBrowser.pending');
    await eventually(() =>
      expect(document.activeElement?.getAttribute('data-testid')).toBe('tableBrowser.pending.cancel'),
    );
    await click('tableBrowser.pending.cancel');
    expect(await closing).toBe(false);
  });
});

describe('closing the window or quitting with pending changes (hunt 5 F11, F12)', () => {
  const closing = async (reason: 'window' | 'quit', tabId: string) => {
    const tab = app!.shell.workspace.tabs.find((t) => t.id === tabId);
    return app!.shell.registry.tabTypes.get('table')?.closing?.(tab!, reason) ?? null;
  };

  it('asks nothing without pending changes', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    expect(await closing('window', c.tabId)).toBeNull();
    expect(await closing('quit', c.tabId)).toBeNull();
  });

  it('asks to commit, discard or cancel, as closing the tab does, for a window close and a quit alike', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    c.editing.onInsertRow({ after: null });
    const forQuit = await closing('quit', c.tabId);
    expect(forQuit).not.toBeNull();
    const kept = forQuit!();
    await click('tableBrowser.pending.cancel');
    expect(await kept).toBe(false);
    const forWindow = await closing('window', c.tabId);
    const discarded = forWindow!();
    await click('tableBrowser.pending.discard');
    expect(await discarded).toBe(true);
    expect(c.edits.pending.value).toBe(0);
  });
});

describe('menus and the active row', () => {
  it('offers "Open data" for tables, views and materialized views', async () => {
    app = await mountTable();
    const items = (kind: 'table' | 'view' | 'materializedView' | 'function') => {
      const ref = { ...sqliteRef('x'), kind };
      const context = { ...app!.shell.context.view, target: { ref, connectionId: ref.connectionId } };
      return app!.shell.registry.menus.filter(
        (m) => m.menu === 'objectContext' && m.command === 'tableBrowser.open' && (m.when?.(context) ?? true),
      );
    };
    expect(items('table')).toHaveLength(1);
    expect(items('view')).toHaveLength(1);
    expect(items('materializedView')).toHaveLength(1);
    expect(items('function')).toHaveLength(0);
  });

  it('builds the cell menu with quick filters and gridContext contributions', async () => {
    const extra = defineFeature({
      id: 'grid-extra',
      commands: [{ id: 'gridExtra.hello', title: 'fixture.hello', run: () => undefined }],
      menus: [{ menu: 'gridContext', command: 'gridExtra.hello' }],
    });
    app = await mountTable({ features: [{ feature: extra, applet: 'database' }] });
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    const menu = c.editing.contextMenu({ kind: 'cell', row: 0, column: 'code' });
    const ids = menu.flatMap((item) => (item.type === 'item' ? [item.id] : []));
    expect(ids).toEqual(
      expect.arrayContaining(['filter.eq', 'filter.neq', 'filter.isNull', 'contribution.gridExtra.hello']),
    );
    const eq = menu.find((item) => item.type === 'item' && item.id === 'filter.eq');
    if (eq?.type === 'item') eq.run();
    await eventually(() => expect(c.result.value?.rowCount).toBe(1));
  });

  it('names the reason in a disabled menu item, and drops it once the item is enabled', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    await eventually(() => expect(c.notEditable.value).toBeNull());
    const find = (id: string) => {
      const found = c.editing
        .contextMenu({ kind: 'cell', row: 0, column: 'name' })
        .find((item) => item.type === 'item' && item.id === id);
      return found?.type === 'item' ? { label: found.label, disabled: found.disabled } : null;
    };
    expect(find('row.delete')).toEqual({ label: 'Delete row', disabled: false });
    const info = app.shell.connections.activeInfo;
    if (info) app.shell.connections.opened({ ...info, safety: { ...info.safety, level: 'readOnly' } });
    await eventually(() => expect(c.notEditable.value).toBe('readOnly'));
    expect(find('row.delete')).toEqual({ label: 'Delete row (safe mode is read-only)', disabled: true });
  });

  it('publishes the active row, with staged values, and stages edits through setValue', async () => {
    app = await mountTable();
    const c = await openTable(app, sqliteRef('countries'));
    await c.source.value?.ensureRange(0, 10);
    c.editing.onSelection({ ranges: [], active: { row: 0, column: 'name' } });
    const active = app.shell.services.get('activeRow').get();
    expect(active).toMatchObject({ source: 'table', tabId: c.tabId, rowIndex: 0, editable: true });
    expect(active?.columns.map((col) => col.key)).toEqual(['code', 'name']);
    active?.setValue?.('name', 'From the panel');
    await settle();
    expect(c.edits.staged(0, 'name')).toBe('From the panel');
    expect(app.shell.services.get('activeRow').get()?.values[1]).toBe('From the panel');
  });
});

describe('prod-eu', () => {
  it('runs executionConfirm before a destructive commit on production', async () => {
    app = await mountTable({ connectionId: CONNECTION_IDS.prodEu });
    const c = await openTable(app, {
      connectionId: CONNECTION_IDS.prodEu,
      database: 'shop',
      schema: 'public',
      name: 'countries',
      kind: 'table',
    });
    await c.source.value?.ensureRange(0, 10);
    await c.editing.onDeleteRows({ rows: [0] });
    await c.review.start();
    expect(c.review.review.value?.confirmation).not.toBeNull();
  });
});
