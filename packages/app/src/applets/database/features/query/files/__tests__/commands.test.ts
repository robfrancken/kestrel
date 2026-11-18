import type { WorkspaceState } from '@suite/contracts';
import { MOCK_SQL_FILE_PATHS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import {
  controller,
  mountQuery,
  newTab,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import type { QueryTabPayload } from '#app/applets/database/features/query/composables/tab-controller';
import { buildMenuModel } from '#app/services/menu';
import { RECENT_KEY } from '../recent';

// Database 1.x §6.1: opening SQL files, recent files, file tab titles, the tab's file commands and outside changes,
// on the mock core's `files` scenario.

const [MONTHLY = '', ORDERS = '', CUSTOMERS = ''] = MOCK_SQL_FILE_PATHS;
const ORDERS_TEXT = 'SELECT * FROM orders\nORDER BY created_at DESC\nLIMIT 50;\n';

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const open = async (a: TestApp, path: string): Promise<string> =>
  (await a.shell.commands.execute('query.openFile', { path })) as string;

const titleOf = (a: TestApp, tabId: string): string => {
  const tab = a.shell.workspace.tabs.find((candidate) => candidate.id === tabId);
  return tab ? (a.shell.registry.tabTypes.get(tab.type)?.title(tab) ?? '') : '';
};

/**
 * The requests the window sends from now on. The RPC client's methods are proxies vi.spyOn can't wrap: the requests
 * are read off the transport.
 */
function recordRequests(a: TestApp): { method: string; params: unknown }[] {
  const transport = a.transport();
  const send = transport.send.bind(transport);
  const sent: { method: string; params: unknown }[] = [];
  transport.send = (message) => {
    sent.push(message as { method: string; params: unknown });
    send(message);
  };
  return sent;
}

/** The file tabs in the layouts the window saved. */
const savedFiles = (sent: readonly { method: string; params: unknown }[]): string[] =>
  sent.flatMap(({ method, params }) =>
    method === 'workspace.save'
      ? (params as { state: WorkspaceState }).state.database.connections.flatMap((bucket) =>
          bucket.tabs.flatMap((tab) => {
            const path = (tab.payload as Partial<QueryTabPayload>).file?.path;
            return path === undefined ? [] : [path];
          }),
        )
      : [],
  );

/** The File menu's label for query.save, for the window's active tab. */
const saveLabel = (a: TestApp): string | undefined => {
  const model = buildMenuModel({
    registry: a.shell.registry,
    commands: a.shell.commands,
    keymap: a.shell.keymap.value,
    context: a.shell.context.view,
    platform: 'darwin',
    t: (key, params) => a.shell.featureContext.i18n.t(key, params),
  });
  const file = model.menus.find((menu) => menu.id === 'app.file');
  const item = file?.items.find((each) => each.type === 'command' && each.commandId === 'query.save');
  return item?.type === 'command' ? item.label : undefined;
};

// Hunt 5, design question 11: File → Save names what it saves, the file on a SQL file's tab, else the query.
describe('File → Save', () => {
  it('reads Save file on a SQL file tab and Save query on a query tab', async () => {
    app = await mountQuery({ scenario: 'files' });
    await newTab(app);
    await settle();
    expect(saveLabel(app)).toBe('Save query');
    await open(app, MONTHLY);
    await settle();
    expect(saveLabel(app)).toBe('Save file');
  });
});

describe('opening SQL files', () => {
  it('opens a file clean in a tab named after it, replacing an empty untitled tab', async () => {
    app = await mountQuery({ scenario: 'files' });
    const untitled = await newTab(app);
    const id = await open(app, ORDERS);
    const tab = await controller(id);
    expect(tab.text.value).toBe(ORDERS_TEXT);
    expect(tab.file.modified.value).toBe(false);
    expect(app.shell.workspace.tabs.map((t) => t.id)).toEqual([id]);
    expect(app.shell.workspace.tabs.some((t) => t.id === untitled.id)).toBe(false);
    expect(titleOf(app, id)).toBe('orders.sql');
    await waitFor(`shell.tab.${id}`);
    expect(byTestId(`shell.tab.${id}`)?.getAttribute('title')).toBe(ORDERS);
    await waitFor('query.file.bar');
    expect(byTestId('query.file.bar.format')?.textContent?.trim()).toBe('UTF-8 · CRLF');
  });

  it('keeps a tab with text and focuses a tab that already has the file', async () => {
    app = await mountQuery({ scenario: 'files' });
    const typed = await newTab(app, { sql: 'select 1' });
    const first = await open(app, MONTHLY);
    await newTab(app);
    expect(await open(app, MONTHLY)).toBe(first);
    expect(app.shell.tabs.active()?.id).toBe(first);
    expect(app.shell.workspace.tabs.map((t) => t.id)).toContain(typed.id);
    expect(app.shell.workspace.tabs.filter((t) => titleOf(app!, t.id) === 'monthly.sql')).toHaveLength(1);
  });

  it('opens several files from the native dialog, in its default folder', async () => {
    app = await mountQuery({ scenario: 'files' });
    const platform = app.shell.featureContext.platform;
    Object.assign(platform, { isElectron: true });
    const openFile = vi.spyOn(platform, 'openFile').mockResolvedValue([MONTHLY, CUSTOMERS]);
    const first = await open(app, ORDERS);
    await app.shell.commands.execute('query.openFile');
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({ multiple: true, defaultPath: '/mock/project/queries' }),
    );
    await until(() => app!.shell.workspace.tabs.length === 3);
    expect(app.shell.workspace.tabs.map((t) => titleOf(app!, t.id))).toEqual([
      'orders.sql',
      'monthly.sql',
      'customers.sql',
    ]);
    expect(app.shell.workspace.tabs[0]?.id).toBe(first);
  });

  it('adds the folder to the title when two tabs have a file of the same name', async () => {
    app = await mountQuery({ scenario: 'files' });
    await app.shell.core.client.sqlFiles.write({
      path: '/mock/other/orders.sql',
      text: 'select 2;\n',
      encoding: 'utf8',
      eol: 'lf',
      expect: 'new',
    });
    const a = await open(app, ORDERS);
    expect(titleOf(app, a)).toBe('orders.sql');
    const b = await open(app, '/mock/other/orders.sql');
    expect(titleOf(app, a)).toBe('orders.sql — queries');
    expect(titleOf(app, b)).toBe('orders.sql — other');
  });

  it('remembers opened files newest first, and drops a gone one with a toast', async () => {
    app = await mountQuery({ scenario: 'files' });
    const client = app.shell.core.client;
    await open(app, MONTHLY);
    await open(app, ORDERS);
    await settle(50);
    const recent = (await client.uiState.get({ key: RECENT_KEY })).value as { path: string }[];
    expect(recent.map((entry) => entry.path)).toEqual([ORDERS, MONTHLY]);
    expect((await client.uiState.get({ key: 'query.lastFolder' })).value).toBe('/mock/project/queries');

    await client.uiState.set({
      key: RECENT_KEY,
      value: [{ path: '/mock/gone.sql', openedAt: '2026-10-18T10:00:00.000Z' }, ...recent],
    });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await open(app, '/mock/gone.sql');
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warning' }));
    await settle(50);
    const after = (await client.uiState.get({ key: RECENT_KEY })).value as { path: string }[];
    expect(after.map((entry) => entry.path)).toEqual([ORDERS, MONTHLY]);
  });

  it('opens a file from the recent files list, and clears the list and the chosen files', async () => {
    app = await mountQuery({ scenario: 'files' });
    await open(app, MONTHLY);
    await settle(50);
    await app.shell.commands.execute('query.openRecentFile');
    const item = await waitFor('query.file.recent.item.0');
    expect(item.textContent).toContain('monthly.sql');
    await newTab(app, { sql: 'x' });
    item.click();
    await until(() => titleOf(app!, app!.shell.tabs.active()?.id ?? '') === 'monthly.sql');
    await app.shell.commands.execute('query.openRecentFile');
    const sent = recordRequests(app);
    (await waitFor('query.file.recent.clear')).click();
    await settle(50);
    expect((await app.shell.core.client.uiState.get({ key: RECENT_KEY })).value).toEqual([]);
    // ROB-89: the core forgets the files the user chose, except the ones open in this window.
    expect(sent).toContainEqual(
      expect.objectContaining({ method: 'sqlFiles.forget', params: { keep: [MONTHLY] } }),
    );
  });

  // ROB-98: Clear recent files in another window keeps the files in every window's saved layout, so a file tab is
  // saved at once, not after the layout's debounce (500 ms).
  it('saves the layout as soon as a tab gains a file, opened or saved as', async () => {
    app = await mountQuery({ scenario: 'files' });
    const sent = recordRequests(app);
    await open(app, ORDERS);
    await settle(50);
    expect(savedFiles(sent)).toContain(ORDERS);

    const tab = await newTab(app, { sql: 'SELECT 7;\n' });
    await app.shell.commands.execute('query.saveFileAs', { tabId: tab.id, path: '/mock/new/seven.sql' });
    await settle(50);
    expect(savedFiles(sent)).toContain('/mock/new/seven.sql');
  });
});

describe('file tabs', () => {
  it('always restores only modified file tabs', async () => {
    app = await mountQuery({ scenario: 'files' });
    const id = await open(app, ORDERS);
    const tab = await controller(id);
    const plain = await newTab(app, { sql: 'select 1' });
    const type = app.shell.registry.tabTypes.get('query');
    const state = (tabId: string) => app!.shell.workspace.tabs.find((t) => t.id === tabId)!;
    expect(type?.restoreAlways?.(state(id))).toBe(false);
    expect(type?.restoreAlways?.(state(plain.id))).toBe(false);
    tab.setText('edited');
    await settle();
    expect((state(id).payload as QueryTabPayload).file?.modified).toBe(true);
    expect(type?.restoreAlways?.(state(id))).toBe(true);
    expect(type?.status?.(state(id))).toEqual({ modified: true, description: ORDERS });
    await waitFor(`shell.tab.${id}.modified`);
  });

  it('reveals the file, copies its path and reverts it from the tab menu', async () => {
    app = await mountQuery({ scenario: 'files' });
    const id = await open(app, ORDERS);
    const tab = await controller(id);
    const platform = app.shell.featureContext.platform;
    const reveal = vi.spyOn(platform, 'showItemInFolder').mockImplementation(() => undefined);
    const copy = vi.spyOn(platform.clipboard, 'writeText').mockResolvedValue();
    await newTab(app, { sql: 'select 1' });
    // Tab context menus act on their tab, which needn't be the active one.
    await app.shell.commands.run('query.revealFile', { tabId: id }, 'menu');
    expect(reveal).toHaveBeenCalledWith(ORDERS);
    await app.shell.commands.run('query.copyFilePath', { tabId: id }, 'menu');
    expect(copy).toHaveBeenCalledWith(ORDERS);
    tab.setText('edited');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    await app.shell.commands.run('query.revertFile', { tabId: id }, 'menu');
    expect(confirm).toHaveBeenCalledOnce();
    expect(tab.text.value).toBe(ORDERS_TEXT);
    expect(tab.file.modified.value).toBe(false);
    const entries = app.shell.registry.menus.filter((m) => m.menu === 'tabContext').map((m) => m.command);
    expect(entries).toEqual(['query.revealFile', 'query.copyFilePath', 'query.revertFile']);
  });

  it('reloads a clean tab and shows the banner on a modified one when the window gains focus', async () => {
    app = await mountQuery({ scenario: 'files' });
    const client = app.shell.core.client;
    const clean = await controller(await open(app, MONTHLY));
    const edited = await controller(await open(app, ORDERS));
    edited.setText('mine\n');
    for (const path of [MONTHLY, ORDERS])
      await client.sqlFiles.write({ path, text: 'theirs\n', encoding: 'utf8', eol: 'lf', expect: 'any' });
    window.dispatchEvent(new Event('focus'));
    await until(() => clean.text.value === 'theirs\n' && edited.file.banner.value === 'changedOnDisk');
    expect(edited.text.value).toBe('mine\n');
    const banner = await waitFor('query.file.banner');
    expect(banner.dataset['banner']).toBe('changedOnDisk');
    expect(byTestId('query.file.banner.message')?.textContent).toContain('orders.sql changed on disk.');
    byTestId('query.file.banner.keep')?.click();
    await until(() => byTestId('query.file.banner') === null);
  });
});
