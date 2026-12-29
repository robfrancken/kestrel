import type { SavedQuery } from '@suite/contracts';
import { createMockCore } from '@suite/mock-core';
import { createMockCoreClient } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import { attach } from '../composables/host';
import { buildTree, createLibrary, followChanges } from '../composables/library';
import feature from '../feature';
import catalog from '../locales/en.json';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// Saved queries (WP 2.3 item 8, acceptance criterion 8). The fixtures: folder Reports with a subfolder Monthly;
// "Top customers" (prod-eu) in Reports and "Orders this month" (global) in Monthly.

const REPORTS = '0191f0a0-0000-7000-8000-00000000c001';
const MONTHLY = '0191f0a0-0000-7000-8000-00000000c002';
const TOP = '0191f0a0-0000-7000-8000-00000000d001';
const ORDERS = '0191f0a0-0000-7000-8000-00000000d002';

describe('library', () => {
  // Review of #496, item 4: a load that started before an optimistic change, or that a newer load superseded, changes
  // nothing when it ends late.
  it('a stale load neither undoes an optimistic move nor reports its failure', async () => {
    const core = createMockCoreClient();
    const real = core.savedQueries;
    let release: (() => void) | null = null;
    let fail = false;
    const slowList = async () => {
      const list = await real.list();
      await new Promise<void>((resolve) => (release = resolve));
      if (fail) throw new Error('stale failure');
      return list;
    };
    // The client's namespaces are proxies: wrap rather than spread, so every other method stays.
    const api = new Proxy(real, {
      get: (target, key, receiver): unknown =>
        key === 'list' ? slowList : Reflect.get(target, key, receiver),
    });
    const library = createLibrary(api);
    const first = library.load();
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();
    await first;
    const query = library.queries.value.find((q) => q.id === TOP)!;
    // A load starts, then the user moves the query before it answers.
    release = null;
    const stale = library.load();
    await vi.waitFor(() => expect(release).not.toBeNull());
    const finishStale = release!;
    await library.moveQuery(TOP, null, 0);
    expect(library.queries.value.find((q) => q.id === TOP)?.folderId).toBeNull();
    finishStale();
    await stale;
    expect(library.queries.value.find((q) => q.id === TOP)?.folderId).toBeNull();
    expect(query.folderId).toBe(REPORTS);
    // A load superseded by a newer one fails late: no error shows.
    release = null;
    fail = true;
    const superseded = library.load();
    await vi.waitFor(() => expect(release).not.toBeNull());
    const failLate = release!;
    release = null;
    fail = false;
    const newer = library.load();
    await vi.waitFor(() => expect(release).not.toBeNull());
    release!();
    await newer;
    fail = true;
    failLate();
    await superseded;
    expect(library.error.value).toBeNull();
  });

  // WP 5.20 plan PR 3: another window, an import or sync saves; the library hears savedQueries.changed and reloads.
  it('the saved-queries library reloads on savedQueries.changed', async () => {
    const mock = createMockCore({ validateResults: true });
    const here = mock.createClient({ windowId: 'here' });
    const elsewhere = mock.createClient({ windowId: 'elsewhere' });
    const library = createLibrary(here.savedQueries);
    const stop = followChanges(library, here);
    await library.load();
    const before = library.queries.value.length;
    await elsewhere.savedQueries.save({
      query: { name: 'From elsewhere', sql: 'SELECT 2', folderId: null, connectionId: null, order: 0 },
    });
    await vi.waitFor(() => expect(library.queries.value).toHaveLength(before + 1));
    stop();
    await elsewhere.savedQueries.save({
      query: { name: 'Unheard', sql: 'SELECT 3', folderId: null, connectionId: null, order: 1 },
    });
    await settle();
    expect(library.queries.value).toHaveLength(before + 1);
    mock.close();
  });

  it('loads folders and queries and builds the tree', async () => {
    const library = createLibrary(createMockCoreClient().savedQueries);
    await library.load();
    const tree = buildTree(library.folders.value, library.queries.value, '');
    expect(tree.map((n) => n.id)).toEqual([REPORTS]);
    const reports = tree[0];
    expect(reports?.kind === 'folder' && reports.children.map((n) => n.id)).toEqual([MONTHLY, TOP]);
  });

  it('search keeps matching queries and their folders, by name or SQL', async () => {
    const library = createLibrary(createMockCoreClient().savedQueries);
    await library.load();
    const tree = buildTree(library.folders.value, library.queries.value, 'date_trunc');
    const reports = tree[0];
    expect(reports?.kind === 'folder' && reports.children.map((n) => n.id)).toEqual([MONTHLY]);
    expect(buildTree(library.folders.value, library.queries.value, 'nothing matches')).toEqual([]);
  });

  it('moves a query through savedQueries.move, renumbering its new siblings', async () => {
    const core = createMockCoreClient();
    const library = createLibrary(core.savedQueries);
    await library.load();
    expect(await library.moveQuery(ORDERS, REPORTS, 0)).toBe(true);
    const { queries } = await core.savedQueries.list();
    const inReports = queries.filter((q) => q.folderId === REPORTS).sort((a, b) => a.order - b.order);
    expect(inReports.map((q) => q.id)).toEqual([ORDERS, TOP]);
    expect(library.queries.value.find((q) => q.id === ORDERS)?.folderId).toBe(REPORTS);
  });

  it('reverts a move the core rejects', async () => {
    const core = createMockCoreClient();
    // The client is a proxy: delegate instead of spreading it.
    const real = core.savedQueries;
    const api: typeof real = {
      list: () => real.list(),
      save: (params) => real.save(params),
      delete: (params) => real.delete(params),
      saveFolder: (params) => real.saveFolder(params),
      deleteFolder: (params) => real.deleteFolder(params),
      move: vi.fn(() => Promise.reject(new Error('disk full'))),
    };
    const library = createLibrary(api);
    await library.load();
    const before = library.queries.value;
    expect(await library.moveQuery(ORDERS, null, 0)).toBe(false);
    expect(library.queries.value).toEqual(before);
    expect(library.error.value).toContain('disk full');
  });

  it('moves a folder, but never into itself or its own subfolder', async () => {
    const core = createMockCoreClient();
    const library = createLibrary(core.savedQueries);
    await library.load();
    expect(await library.moveFolder(REPORTS, MONTHLY)).toBe(false);
    expect(await library.moveFolder(MONTHLY, null)).toBe(true);
    const { folders } = await core.savedQueries.list();
    expect(folders.find((f) => f.id === MONTHLY)?.parentId).toBeNull();
  });
});

// The panel and the save dialog, on the mock core.

const calls: { id: string; args: unknown }[] = [];
const queryCommands = (ids: string[]) =>
  defineFeature({
    id: 'query-test',
    commands: ids.map((id) => ({ id, title: id, run: (args: unknown) => void calls.push({ id, args }) })),
  });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  calls.length = 0;
});

async function mount(commands: string[] = ['query.openSaved']): Promise<TestApp> {
  app = await mountTestApp({
    features: [
      { feature, applet: 'database' },
      { feature: queryCommands(commands), applet: 'database' },
    ],
    catalogs: [catalog],
  });
  await openConnection(app, CONNECTION_IDS.localSqlite);
  return app;
}

async function openPanel(commands?: string[]): Promise<TestApp> {
  await mount(commands);
  await app!.shell.featureContext.commands.execute('savedQueries.show');
  await waitFor(`saved-queries.query.${TOP}`);
  return app!;
}

const click = async (id: string): Promise<void> => {
  (await waitFor(id)).click();
  await settle();
};

const type = async (id: string, value: string): Promise<void> => {
  const input = (await waitFor(id)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle();
};

const choose = async (id: string, value: string): Promise<void> => {
  const select = (await waitFor(id)) as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event('change'));
  await settle();
};

const drag = async (from: string, to: string): Promise<void> => {
  const source = await waitFor(from);
  const target = await waitFor(to);
  source.dispatchEvent(new Event('dragstart', { bubbles: true }));
  target.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
  target.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
  source.dispatchEvent(new Event('dragend', { bubbles: true }));
  await settle();
};

const list = () => app!.shell.core.client.savedQueries.list();

describe('saved-queries panel', () => {
  // WP 3.6, CONS-1: a library that failed to load looked like an empty one.
  it('shows a load failure with Retry, not the empty state', async () => {
    await mount();
    // A library over a savedQueries.list that fails until `failing` is cleared.
    const ctx = app!.shell.featureContext;
    let failing = true;
    const real = ctx.core.savedQueries;
    const api = new Proxy(real, {
      get: (target, prop) =>
        prop === 'list'
          ? () => (failing ? Promise.reject(new Error('disk is gone')) : target.list())
          : (Reflect.get(target, prop) as unknown),
    });
    attach({
      ...ctx,
      core: new Proxy(ctx.core, {
        get: (t, p) => (p === 'savedQueries' ? api : (Reflect.get(t, p) as unknown)),
      }),
    });
    await app!.shell.featureContext.commands.execute('savedQueries.show');
    await settle(50);
    const error = await waitFor('saved-queries.error');
    expect(error.textContent).toContain('disk is gone');
    expect(byTestId('saved-queries.empty')).toBeNull();
    failing = false;
    await click('saved-queries.error.retry');
    await waitFor(`saved-queries.query.${TOP}`);
    expect(byTestId('saved-queries.error')).toBeNull();
  });

  it('lists folders and queries from savedQueries.list', async () => {
    await openPanel();
    expect(byTestId(`saved-queries.folder.${REPORTS}`)?.textContent).toContain('Reports');
    expect(byTestId(`saved-queries.folder.${MONTHLY}`)?.textContent).toContain('Monthly');
    expect(byTestId(`saved-queries.query.${ORDERS}`)?.textContent).toContain('Orders this month');
  });

  it("keeps a row's actions over its right end, shown on hover or focus, and in line while it moves", async () => {
    await openPanel();
    // The polish pass (2026-12-24): names get the row's width; the actions don't hold a gap open beside them.
    const actions = () => byTestId(`saved-queries.query.${TOP}.rename`)?.parentElement;
    expect(actions()?.classList.contains('absolute')).toBe(true);
    expect(actions()?.classList.contains('opacity-0')).toBe(true);
    expect(actions()?.classList.contains('group-hover:opacity-100')).toBe(true);
    expect(actions()?.classList.contains('group-focus-within:opacity-100')).toBe(true);
    await click(`saved-queries.query.${TOP}.move`);
    await waitFor(`saved-queries.query.${TOP}.moveTo`);
    expect(actions()?.classList.contains('absolute')).toBe(false);
    expect(actions()?.classList.contains('opacity-0')).toBe(false);
  });

  it('searches', async () => {
    await openPanel();
    await type('saved-queries.search', 'top');
    await settle(150);
    expect(byTestId(`saved-queries.query.${TOP}`)).not.toBeNull();
    expect(byTestId(`saved-queries.query.${ORDERS}`)).toBeNull();
  });

  it('collapses and expands a folder', async () => {
    await openPanel();
    await click(`saved-queries.folder.${MONTHLY}.toggle`);
    expect(byTestId(`saved-queries.query.${ORDERS}`)).toBeNull();
    await click(`saved-queries.folder.${MONTHLY}.toggle`);
    expect(byTestId(`saved-queries.query.${ORDERS}`)).not.toBeNull();
  });

  it('drags a query onto a folder, and to the top level', async () => {
    await openPanel();
    await drag(`saved-queries.query.${ORDERS}`, `saved-queries.folder.${REPORTS}`);
    expect((await list()).queries.find((q) => q.id === ORDERS)?.folderId).toBe(REPORTS);
    await drag(`saved-queries.query.${ORDERS}`, 'saved-queries.root');
    expect((await list()).queries.find((q) => q.id === ORDERS)?.folderId).toBeNull();
  });

  it('drops a query before another query', async () => {
    await openPanel();
    await drag(`saved-queries.query.${ORDERS}`, `saved-queries.query.${TOP}`);
    const inReports = (await list()).queries
      .filter((q) => q.folderId === REPORTS)
      .sort((a, b) => a.order - b.order);
    expect(inReports.map((q) => q.id)).toEqual([ORDERS, TOP]);
  });

  it('moves a query from the keyboard with the move select', async () => {
    await openPanel();
    await click(`saved-queries.query.${TOP}.move`);
    await choose(`saved-queries.query.${TOP}.moveTo`, MONTHLY);
    expect((await list()).queries.find((q) => q.id === TOP)?.folderId).toBe(MONTHLY);
  });

  it('moves a folder from the keyboard, focusing the folder select', async () => {
    await openPanel();
    await click(`saved-queries.folder.${MONTHLY}.move`);
    const select = await waitFor(`saved-queries.folder.${MONTHLY}.moveTo`);
    expect(document.activeElement).toBe(select);
    await choose(`saved-queries.folder.${MONTHLY}.moveTo`, '__root__');
    expect((await list()).folders.find((f) => f.id === MONTHLY)?.parentId).toBeNull();
  });

  it('focuses the query move select when it opens', async () => {
    await openPanel();
    await click(`saved-queries.query.${TOP}.move`);
    expect(document.activeElement).toBe(await waitFor(`saved-queries.query.${TOP}.moveTo`));
  });

  it('drags a folder into another folder', async () => {
    await openPanel();
    await click('saved-queries.newFolder');
    await type('shell.dialog.input', 'Adhoc');
    await click('shell.dialog.confirm');
    const adhoc = (await list()).folders.find((f) => f.name === 'Adhoc');
    expect(adhoc?.parentId).toBeNull();
    await drag(`saved-queries.folder.${adhoc!.id}`, `saved-queries.folder.${REPORTS}`);
    expect((await list()).folders.find((f) => f.id === adhoc!.id)?.parentId).toBe(REPORTS);
  });

  it('renames a query and a folder', async () => {
    await openPanel();
    await click(`saved-queries.query.${TOP}.rename`);
    await type('shell.dialog.input', 'Best customers');
    await click('shell.dialog.confirm');
    expect((await list()).queries.find((q) => q.id === TOP)?.name).toBe('Best customers');
    expect(byTestId(`saved-queries.query.${TOP}`)?.textContent).toContain('Best customers');
    await click(`saved-queries.folder.${MONTHLY}.rename`);
    await type('shell.dialog.input', 'Per month');
    await click('shell.dialog.confirm');
    expect((await list()).folders.find((f) => f.id === MONTHLY)?.name).toBe('Per month');
  });

  it('deletes a query and a folder after confirmation; the folder’s queries move to its parent', async () => {
    await openPanel();
    await click(`saved-queries.query.${TOP}.delete`);
    expect(byTestId('shell.dialog')?.textContent).toContain('Top customers');
    await click('shell.dialog.confirm');
    expect((await list()).queries.map((q) => q.id)).not.toContain(TOP);
    await click(`saved-queries.folder.${MONTHLY}.delete`);
    await click('shell.dialog.confirm');
    const after = await list();
    expect(after.folders.map((f) => f.id)).not.toContain(MONTHLY);
    expect(after.queries.find((q) => q.id === ORDERS)?.folderId).toBe(REPORTS);
  });

  it('opens a query through query.openSaved, and hides "open" without it', async () => {
    await openPanel();
    await click(`saved-queries.query.${TOP}.open`);
    expect(calls).toEqual([{ id: 'query.openSaved', args: { savedQueryId: TOP } }]);
    app?.unmount();
    await openPanel([]);
    expect(byTestId(`saved-queries.query.${TOP}.open`)).toBeNull();
  });
});

describe('savedQueries.saveDialog', () => {
  it('saves a new query with a name, folder and connection scope', async () => {
    await mount();
    const done = app!.shell.featureContext.commands.execute('savedQueries.saveDialog', {
      sql: 'SELECT 42',
      connectionId: CONNECTION_IDS.localSqlite,
    });
    await type('saved-queries.save.name', 'The answer');
    const only = document.querySelector(
      '[data-testid="saved-queries.save.scope"] option[value="connection"]',
    );
    expect(only?.textContent?.trim()).toMatch(/^Only \S/);
    expect(only?.textContent).not.toContain(CONNECTION_IDS.localSqlite);
    expect(byTestId('saved-queries.save.confirm')?.textContent?.trim()).toBe('Save');
    await choose('saved-queries.save.folder', MONTHLY);
    await choose('saved-queries.save.scope', 'connection');
    await click('saved-queries.save.confirm');
    const saved = (await done) as SavedQuery;
    expect(saved).toMatchObject({
      name: 'The answer',
      sql: 'SELECT 42',
      folderId: MONTHLY,
      connectionId: CONNECTION_IDS.localSqlite,
    });
    expect((await list()).queries.map((q) => q.id)).toContain(saved.id);
    expect(byTestId('saved-queries.save')).toBeNull();
  });

  it('defaults to global, and refuses an empty name', async () => {
    await mount();
    const done = app!.shell.featureContext.commands.execute('savedQueries.saveDialog', {
      sql: 'SELECT 1',
      connectionId: CONNECTION_IDS.localSqlite,
    });
    await waitFor('saved-queries.save.confirm');
    expect(inert('saved-queries.save.confirm')).toBe(true);
    expect(reasonOf('saved-queries.save.confirm')).toBe('Give the query a name first');
    // The footer says why Save is disabled, and the reason goes once there is a name.
    expect(byTestId('saved-queries.save.disabledReason')?.textContent?.trim()).toBe(
      'Give the query a name first',
    );
    await type('saved-queries.save.name', 'One');
    expect(byTestId('saved-queries.save.disabledReason')).toBeNull();
    await click('saved-queries.save.confirm');
    expect(((await done) as SavedQuery).connectionId).toBeNull();
  });

  it('updates an existing query in place', async () => {
    await mount();
    const done = app!.shell.featureContext.commands.execute('savedQueries.saveDialog', {
      sql: 'SELECT * FROM customers LIMIT 50;',
      connectionId: CONNECTION_IDS.prodEu,
      savedQueryId: TOP,
    });
    const name = (await waitFor('saved-queries.save.name')) as HTMLInputElement;
    expect(name.value).toBe('Top customers');
    expect(((await waitFor('saved-queries.save.folder')) as HTMLSelectElement).value).toBe(REPORTS);
    expect(byTestId('saved-queries.save.confirm')?.textContent?.trim()).toBe('Replace saved query');
    expect(byTestId('saved-queries.save.replaceHelp')?.textContent).toContain('Overwrites the saved SQL');
    await click('saved-queries.save.confirm');
    const saved = (await done) as SavedQuery;
    expect(saved.id).toBe(TOP);
    const stored = (await list()).queries.find((q) => q.id === TOP);
    expect(stored?.sql).toBe('SELECT * FROM customers LIMIT 50;');
    expect(stored?.connectionId).toBe(CONNECTION_IDS.prodEu);
  });

  it('resolves null when cancelled', async () => {
    await mount();
    const done = app!.shell.featureContext.commands.execute('savedQueries.saveDialog', {
      sql: 'SELECT 1',
      connectionId: null,
    });
    await click('saved-queries.save.cancel');
    expect(await done).toBeNull();
  });

  it('refreshes an open panel after saving', async () => {
    await openPanel();
    const done = app!.shell.featureContext.commands.execute('savedQueries.saveDialog', {
      sql: 'SELECT 7',
      connectionId: null,
    });
    await type('saved-queries.save.name', 'Seven');
    await click('saved-queries.save.confirm');
    const saved = (await done) as SavedQuery;
    await waitFor(`saved-queries.query.${saved.id}`);
  });
});
