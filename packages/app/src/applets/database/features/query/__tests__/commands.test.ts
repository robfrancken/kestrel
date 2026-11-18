import type { ObjectRef } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { byTestId, mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import type { MenuContext } from '#app/shell/types';
import { defineFeature } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';
import {
  CONNECTION_IDS,
  controller,
  mountQuery,
  newTab,
  openAccepting,
  openQueryMenu,
  settle,
  until,
  waitFor,
  watchRequests,
} from './helpers';

// WP 2.3 items 8 and 11 (this feature's side): query.openSaved, query.openHistoryEntry, query.save and Save as…, the
// objectContext entries and the app.query menu.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const activeTab = (a: TestApp) => a.shell.tabs.active();

describe('saved queries and history', () => {
  it('query.openSaved opens the saved query in a tab that saves back to it', async () => {
    app = await mountQuery();
    const { queries } = await app.shell.core.client.savedQueries.list();
    const saved = queries[0];
    if (!saved) throw new Error('The mock has no saved queries');
    const id = (await app.shell.commands.execute('query.openSaved', { savedQueryId: saved.id })) as string;
    const tab = await controller(id);
    expect(activeTab(app)).toMatchObject({ title: saved.name, payload: { savedQueryId: saved.id } });
    expect(tab.text.value).toBe(saved.sql);
    await openQueryMenu();
    const save = await waitFor('query.toolbar.save');
    expect(save.textContent).toContain('Save');
    expect(save.textContent).not.toContain('Save query');
    expect(byTestId('query.toolbar.saveAs')).not.toBeNull();

    tab.setText('SELECT 42 AS answer');
    await app.shell.commands.execute('query.save', { tabId: id });
    const after = await app.shell.core.client.savedQueries.list();
    expect(after.queries.find((q) => q.id === saved.id)?.sql).toBe('SELECT 42 AS answer');
    expect(after.queries).toHaveLength(queries.length);
  });

  it('Save as… creates a new saved query and the tab follows it', async () => {
    app = await mountQuery();
    const { queries } = await app.shell.core.client.savedQueries.list();
    const saved = queries[0];
    if (!saved) throw new Error('The mock has no saved queries');
    const id = (await app.shell.commands.execute('query.openSaved', { savedQueryId: saved.id })) as string;
    await controller(id);
    await app.shell.commands.execute('query.saveAs', { tabId: id, name: 'Copy of it' });
    const after = await app.shell.core.client.savedQueries.list();
    const copy = after.queries.find((q) => q.name === 'Copy of it');
    expect(copy?.sql).toBe(saved.sql);
    expect(activeTab(app)).toMatchObject({ title: 'Copy of it', payload: { savedQueryId: copy?.id } });
  });

  it('query.save saves a new query for the current connection, asking for a name', async () => {
    app = await mountQuery();
    const prompt = vi.spyOn(app.shell.dialogs, 'prompt').mockResolvedValue('Big orders');
    const tab = await newTab(app, { sql: 'SELECT * FROM orders WHERE total > 100' });
    await app.shell.commands.execute('query.save', { tabId: tab.id });
    expect(prompt).toHaveBeenCalledOnce();
    const { queries } = await app.shell.core.client.savedQueries.list();
    const created = queries.find((q) => q.name === 'Big orders');
    expect(created).toMatchObject({
      sql: 'SELECT * FROM orders WHERE total > 100',
      connectionId: CONNECTION_IDS.localSqlite,
      folderId: null,
    });
    expect(activeTab(app)).toMatchObject({ title: 'Big orders', payload: { savedQueryId: created?.id } });
  });

  it('query.save hands over to savedQueries.saveDialog when that command exists', async () => {
    const saveDialog = vi.fn();
    const savedQueries = defineFeature({
      id: 'saved-queries',
      commands: [{ id: 'savedQueries.saveDialog', title: 'query.category', run: saveDialog }],
    });
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: savedQueries, applet: 'database' },
      ],
      catalogs: [catalog],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'SELECT 1' });
    await app.shell.commands.execute('query.save', { tabId: tab.id });
    expect(saveDialog).toHaveBeenCalledWith(
      { sql: 'SELECT 1', connectionId: CONNECTION_IDS.localSqlite },
      expect.anything(),
    );
  });

  it('links the tab to the query the save dialog saved, so the next save updates it', async () => {
    let core: TestApp['shell']['core']['client'] | null = null;
    const saveDialog = vi.fn((args: unknown) => {
      const { sql, connectionId } = args as { sql: string; connectionId: string | null };
      return core?.savedQueries.save({
        query: { name: 'Answer', sql, folderId: null, connectionId, order: 0 },
      });
    });
    const savedQueries = defineFeature({
      id: 'saved-queries',
      commands: [{ id: 'savedQueries.saveDialog', title: 'query.category', run: saveDialog }],
    });
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: savedQueries, applet: 'database' },
      ],
      catalogs: [catalog],
    });
    core = app.shell.core.client;
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'SELECT 1' });
    await app.shell.commands.execute('query.save', { tabId: tab.id });
    const created = (await core.savedQueries.list()).queries.find((q) => q.name === 'Answer');
    expect(activeTab(app)).toMatchObject({ title: 'Answer', payload: { savedQueryId: created?.id } });

    tab.setText('SELECT 42');
    await app.shell.commands.execute('query.save', { tabId: tab.id });
    expect(saveDialog).toHaveBeenCalledOnce();
    const after = (await core.savedQueries.list()).queries.filter((q) => q.name === 'Answer');
    expect(after).toEqual([expect.objectContaining({ id: created?.id, sql: 'SELECT 42' })]);
  });

  it('query.openHistoryEntry opens a tab with that SQL', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT 99 AS from_history;' });
    await app.shell.commands.execute('query.runAll', { tabId: tab.id });
    await until(() => tab.run.value?.finished === true);
    const [entry] = await app.shell.core.client.history.search({ text: 'from_history', limit: 10 });
    if (!entry) throw new Error('No history entry');
    const id = (await app.shell.commands.execute('query.openHistoryEntry', {
      historyId: entry.id,
    })) as string;
    expect(id).not.toBe(tab.id);
    const opened = await controller(id);
    expect(opened.text.value).toBe(entry.sql);
  });
});

describe('query.export', () => {
  const exporter = (calls: unknown[]) =>
    defineFeature({
      id: 'transfer',
      commands: [
        {
          id: 'transfer.export',
          title: 'query.category',
          palette: false,
          run: (args) => void calls.push(args),
        },
      ],
    });

  it('exports the statement at the cursor as a query source, through transfer.export', async () => {
    const calls: unknown[] = [];
    app = await mountTestApp({
      features: [
        { feature, applet: 'database' },
        { feature: exporter(calls), applet: 'database' },
      ],
      catalogs: [catalog],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    const tab = await newTab(app, { sql: 'SELECT 1;\nSELECT 2 AS two;' });
    tab.setCursor({ offset: 14, selection: null });
    await app.shell.commands.execute('query.export', { tabId: tab.id });
    expect(calls).toEqual([
      {
        source: {
          kind: 'query',
          connectionId: CONNECTION_IDS.localSqlite,
          database: tab.session.value?.database ?? null,
          sql: 'SELECT 2 AS two',
        },
      },
    ]);
  });

  it('is in the palette on query tabs only, and only when transfer.export exists', async () => {
    app = await mountQuery();
    const command = app.shell.registry.commands.get('query.export');
    expect(command?.palette ?? true).toBe(true);
    const base = { ...app.shell.context.view, 'tab.type': 'query' };
    expect(command?.when?.({ ...base, commandExists: () => true })).toBe(true);
    expect(command?.when?.({ ...base, commandExists: () => false })).toBe(false);
    expect(command?.when?.({ ...base, 'tab.type': 'table', commandExists: () => true })).toBe(false);
  });
});

describe('menus', () => {
  const ref: ObjectRef = {
    connectionId: CONNECTION_IDS.prodEu,
    database: 'shop',
    schema: 'public',
    name: 'orders',
    kind: 'table',
  };

  it('adds "New query" and "Open in new query tab" to objectContext for tables and views', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const entries = app.shell.registry.menus.filter((m) => m.menu === 'objectContext');
    expect(entries.map((m) => m.title)).toEqual(['query.menu.newQuery', 'query.menu.openInNewTab']);
    const context = { ...app.shell.context.view, target: { ref } } as MenuContext;
    const sql = 'SELECT * FROM "public"."orders" LIMIT 100';
    expect(entries[0]?.args?.(context)).toEqual({ sql, connectionId: CONNECTION_IDS.prodEu });
    expect(entries[1]?.args?.(context)).toEqual({ sql, connectionId: CONNECTION_IDS.prodEu, run: true });
    expect(entries[0]?.when?.(context)).toBe(true);
    const column = {
      ...app.shell.context.view,
      target: { ref: { ...ref, kind: 'function' } },
    } as MenuContext;
    expect(entries[0]?.when?.(column)).toBe(false);

    // Through the command, the tab opens with that SQL.
    const id = (await app.shell.commands.execute('query.newTab', entries[0]?.args?.(context))) as string;
    expect((await controller(id)).text.value).toBe(sql);
  });

  it('quotes with the MySQL dialect on MySQL connections', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.devMaria });
    const entry = app.shell.registry.menus.find((m) => m.menu === 'objectContext');
    const context = {
      ...app.shell.context.view,
      target: { ref: { ...ref, connectionId: CONNECTION_IDS.devMaria, schema: null, database: 'shop_dev' } },
    } as MenuContext;
    expect(entry?.args?.(context)).toMatchObject({ sql: 'SELECT * FROM `shop_dev`.`orders` LIMIT 100' });
  });

  it('lists every query command in the app.query menu, app.edit for find and replace, or app.file for files', async () => {
    app = await mountQuery();
    await settle();
    const inMenu = new Set(
      app.shell.registry.menus
        .filter((m) => m.menu === 'app.query' || m.menu === 'app.edit' || m.menu === 'app.file')
        .map((m) => m.command),
    );
    // Undo and redo are the native Edit menu's own roles; query.insertSnippet takes a body, from the snippets panel;
    // query.showResultView takes the view another feature contributes (WP 5.15), from that feature's own entries.
    const elsewhere = new Set(['query.undo', 'query.redo', 'query.insertSnippet', 'query.showResultView']);
    const commands = [...app.shell.registry.commands.keys()].filter(
      (id) => id.startsWith('query.') && !elsewhere.has(id),
    );
    expect(commands.length).toBeGreaterThan(8);
    for (const id of commands) expect(inMenu, id).toContain(id);
  });

  it('binds query.save to Mod+S on query tabs', async () => {
    app = await mountQuery();
    expect(app.shell.keymap.value.chordFor('query.save')).not.toBeNull();
    expect(
      app.shell.registry.commands
        .get('query.save')
        ?.when?.({ ...app.shell.context.view, 'tab.type': 'table' }),
    ).toBe(false);
  });

  // WP 5.9 (plan Q3): the visual plan takes ⌥⌘E; the text EXPLAIN stays in the menu and the palette, without a key.
  it('Mod+Alt+E runs query.explainVisual; query.explain has no default key', async () => {
    app = await mountQuery();
    const keymap = app.shell.keymap.value;
    expect(app.shell.registry.commands.get('query.explainVisual')?.keybinding).toEqual({ key: 'Mod+Alt+E' });
    expect(keymap.chordFor('query.explainVisual')).not.toBeNull();
    expect(app.shell.registry.commands.get('query.explain')?.keybinding).toBeUndefined();
    expect(keymap.chordFor('query.explain')).toBeNull();
  });
});

describe('query.newTab on a database, with a plan (WP 5.10)', () => {
  it('opens a tab on the database it names', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const tab = await newTab(app, {
      sql: 'SELECT 1',
      connectionId: CONNECTION_IDS.prodEu,
      database: 'postgres',
    });
    await until(() => tab.session.value?.database === 'postgres');
    expect(tab.session.value?.database).toBe('postgres');
  });

  it('opens a tab that shows the plan it was given, without planning again', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const requests = watchRequests(app, 'explain.plan');
    const runs = watchRequests(app, 'query.run');
    const { plan } = await app.shell.core.client.explain.running({
      connectionId: CONNECTION_IDS.prodEu,
      processId: '4102',
    });
    const sql = "UPDATE orders SET status = 'shipped' WHERE id = 9001";
    const tab = await newTab(app, { sql, connectionId: CONNECTION_IDS.prodEu, plan });
    expect(tab.text.value).toBe(sql);
    expect(tab.plan.value).toMatchObject({ status: 'done', sql, sqlOffset: 0, analyze: false, error: null });
    expect(tab.plan.value?.plan).toEqual(plan);
    expect(tab.flow.active.value).toBe('plan');
    expect(requests.params).toEqual([]);
    expect(runs.params).toEqual([]);
  });
});

describe('query.insertSnippet (WP 5.13, SNIP-1)', () => {
  const BODY = 'SELECT * FROM ${1:table} LIMIT ${2:100}';
  // happy-dom fires selectionchange synchronously when the editor takes focus, which CodeMirror reads mid-update; a
  // browser fires it later (sql-editor's snippets test does the same). The browser spec covers the focus.
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('inserts into the active query tab at the cursor, with its tab stops', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '' });
    await until(() => tab.editor.value !== null);
    expect(await app.shell.commands.execute('query.insertSnippet', { body: BODY })).toBe(tab.id);
    await until(() => tab.text.value === 'SELECT * FROM table LIMIT 100');
    expect(tab.selection.value).toEqual({ from: 14, to: 19 });
  });

  it('opens a query tab on the active connection first when none is active', async () => {
    app = await mountQuery();
    expect(app.shell.tabs.active()).toBeNull();
    const id = (await app.shell.commands.execute('query.insertSnippet', { body: BODY })) as string;
    const tab = await controller(id);
    await until(() => tab.text.value === 'SELECT * FROM table LIMIT 100');
    expect(activeTab(app)?.id).toBe(id);
  });

  it('does nothing without a body', async () => {
    app = await mountQuery();
    expect(await app.shell.commands.execute('query.insertSnippet', {})).toBeNull();
    expect(app.shell.tabs.active()).toBeNull();
  });
});
