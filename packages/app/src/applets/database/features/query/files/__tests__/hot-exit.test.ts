import { MOCK_SQL_FILE_PATHS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import {
  CONNECTION_IDS,
  controller,
  memoryStorage,
  mountQuery,
  newTab,
  settle,
  until,
} from '#app/applets/database/features/query/__tests__/helpers';

// Database 1.x §6.1, E11: quitting never asks. Unsaved file text lives in the tab's draft; with startup.restoreTabs
// off only modified file tabs come back, the window opens with no connection and a toast offers to open it.

const [MONTHLY = '', ORDERS = ''] = MOCK_SQL_FILE_PATHS;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const open = async (a: TestApp, path: string) =>
  controller((await a.shell.commands.execute('query.openFile', { path })) as string);

describe('hot exit', () => {
  it('brings a modified file tab back after a restart, modified, with its unsaved text', async () => {
    const storage = memoryStorage();
    app = await mountQuery({ scenario: 'files', storage });
    const tab = await open(app, ORDERS);
    tab.setText('unsaved\n');
    await tab.flushDraft();
    await settle(650);
    app.unmount();
    app = await mountQuery({ scenario: 'files', storage, open: false });
    await until(() => app!.shell.workspace.tabs.some((t) => t.id === tab.id));
    const back = await controller(tab.id);
    expect(back.text.value).toBe('unsaved\n');
    expect(back.file.modified.value).toBe(true);
    expect((await app.shell.core.client.sqlFiles.read({ path: ORDERS })).text).not.toBe('unsaved\n');
  });

  it('with restoreTabs off keeps only modified file tabs, opens on no connection and offers Open', async () => {
    const storage = memoryStorage();
    app = await mountQuery({ scenario: 'files', storage });
    const edited = await open(app, ORDERS);
    await open(app, MONTHLY);
    await newTab(app, { sql: 'select 1' });
    edited.setText('unsaved\n');
    await edited.flushDraft();
    await app.shell.settings.set('startup.restoreTabs', false);
    await settle(650);
    app.unmount();
    app = await mountQuery({ scenario: 'files', storage, open: false });
    expect(app.shell.workspace.activeConnectionId).toBeNull();
    const kept = app.shell.workspace.connections.flatMap((bucket) => bucket.tabs.map((t) => t.id));
    expect(kept).toEqual([edited.id]);
    // The toaster renders it: one shown while the features start, before the app mounts, would be lost.
    const toast = () =>
      [...document.querySelectorAll('[data-sonner-toast]')].find((element) =>
        element.textContent?.includes('Unsaved changes in SQL files of'),
      );
    await until(() => toast() !== undefined);
    const action = [...(toast()?.querySelectorAll('button') ?? [])].find((button) =>
      button.textContent?.trim().startsWith('Open '),
    );
    // The action names the connection it opens, as the title does.
    const name = action?.textContent?.trim().slice('Open '.length) ?? '';
    expect(name).not.toBe('');
    expect(toast()?.textContent).toContain(`Unsaved changes in SQL files of ${name}`);
    expect(action).toBeDefined();
    action?.click();
    await until(() => app!.shell.workspace.activeConnectionId === CONNECTION_IDS.localSqlite);
    const back = await controller(edited.id);
    expect(back.text.value).toBe('unsaved\n');
    expect(back.file.modified.value).toBe(true);
  });
});
