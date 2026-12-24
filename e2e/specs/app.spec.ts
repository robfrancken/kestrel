import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { databaseEndpoint, draft, saveConnection, sqliteConnection } from '../seed/connections';
import { querySql } from '../seed/fixtures';
import {
  closeApp,
  launchWith,
  newQuery,
  openNewWindow,
  openSaved,
  openSqlite,
  pathPicker,
  recordClipboard,
} from './helpers';

// The application (00 §4 APP-2…9; APP-1 is in connections.spec.ts) and several connections at once (CONN-8).

test(
  'several connections at once, one per window, each with many tabs',
  { tag: ['@CONN-8'] },
  async ({ page, app, core, pick }) => {
    await sqliteConnection(core, pick, { name: 'one' });
    await sqliteConnection(core, pick, { name: 'two' });
    await reloadApp(page);
    await openSaved(page, 'one');
    await newQuery(page);
    await newQuery(page);
    const second = await openNewWindow(app);
    await openSaved(second, 'two');
    await newQuery(second);
    await expect(pagesFor(page).explorer.connectionName).toHaveText('one');
    await expect(pagesFor(page).shell.tabs()).toHaveCount(2);
    await expect(pagesFor(second).explorer.connectionName).toHaveText('two');
    await expect(pagesFor(second).shell.tabs()).toHaveCount(1);
    expect(app.windows()).toHaveLength(2);
  },
);

test(
  '"Open in new window" opens the connection in the new window',
  {
    tag: ['@CONN-8'],
  },
  async ({ page, app, core, pick }) => {
    await sqliteConnection(core, pick, { name: 'elsewhere' });
    await reloadApp(page);
    const opened = app.waitForEvent('window');
    await pagesFor(page).welcome.rowMenu('elsewhere', 'connections.openInNewWindow');
    const second = await opened;
    await expect(pagesFor(second).explorer.connectionName).toHaveText('elsewhere', { timeout: 15_000 });
  },
);

/** The window's id, as main knows it. */
const windowIdOf = (page: Page): Promise<string> =>
  page.evaluate(() => (window as unknown as { suite: { windowId: string } }).suite.windowId);

// Hunt 5 F11: closing a window loses its tabs for good, so it asks about everything they hold first, each tab
// brought forward with its own question; Cancel keeps the window. A second window is closed so that the close never
// ends the session (Windows, Linux), which would make it a quit.
test(
  'closing a window asks about pending table edits and unsaved query text first',
  { tag: ['@APP-2', '@DATA-6'] },
  async ({ page, app, core, pick, mainHook }) => {
    const connection = await openSqlite(page, core, pick);
    const second = await openNewWindow(app);
    await openSaved(second, 'shop');
    const { explorer, grid } = pagesFor(second);
    await explorer.open('suite_customers');
    await grid.waitForRows();
    await grid.edit(0, 'name', 'Kept');
    const editor = await newQuery(second);
    await editor.type('SELECT 1 AS unsaved');
    const windowId = await windowIdOf(second);

    await mainHook('closeWindow', windowId);
    await expect(second.getByTestId('tableBrowser.pending')).toBeVisible();
    await second.getByTestId('tableBrowser.pending.cancel').click();
    expect(await mainHook('windowIds')).toContain(windowId);

    await mainHook('closeWindow', windowId);
    await second.getByTestId('tableBrowser.pending.discard').click();
    // Don't save is the window's last question, so the window closes at once and the dialog's page goes with it:
    // answer it with a plain click (shell.answerSaveChanges would check the dialog hides on a page that's gone) and
    // wait for the window instead.
    const saveChanges = second.getByTestId('query.file.saveChanges');
    await expect(saveChanges).toBeVisible();
    await saveChanges.getByTestId('query.file.saveChanges.discard').click();
    await expect.poll(() => mainHook('windowIds')).not.toContain(windowId);
    expect(await mainHook('deletedWorkspaces')).toContain(windowId);
    expect(await querySql(core, connection.id, 'SELECT name FROM suite_customers WHERE id = 1')).not.toEqual([
      ['Kept'],
    ]);
  },
);

// Hunt 5 F12: pending table edits live only in memory, so quitting asks about them, in every window, before anything
// closes; Cancel keeps the app running. Query text comes back on the next start (E11), so it isn't asked about.
test('quitting asks about pending table edits first', { tag: ['@APP-2', '@DATA-6'] }, async ({ dataDir }) => {
  const appDir = path.join(dataDir, 'app');
  let running = await launchWith(appDir);
  try {
    const core = reconnectingCoreClient(running.page);
    await openSqlite(running.page, core, pathPicker(running.app, running.page));
    const { explorer, grid } = pagesFor(running.page);
    const editor = await newQuery(running.page);
    await editor.type('SELECT 2 AS kept_draft');
    await explorer.open('suite_customers');
    await grid.waitForRows();
    await grid.edit(0, 'name', 'Never saved');
    core.close();

    const quit = () => running.app.evaluate(({ app }) => app.quit());
    await quit();
    await expect(running.page.getByTestId('tableBrowser.pending')).toBeVisible();
    await running.page.getByTestId('tableBrowser.pending.cancel').click();
    await expect(running.page.getByTestId('tableBrowser.pending')).toBeHidden();
    expect(running.app.process().exitCode).toBeNull();

    const exited = new Promise((resolve) => running.app.process().once('exit', resolve));
    await quit();
    await running.page.getByTestId('tableBrowser.pending.discard').click();
    await exited;
  } finally {
    await closeApp(running.app);
  }

  running = await launchWith(appDir, { welcome: false });
  try {
    await pagesFor(running.page).home.leave();
    const { shell } = pagesFor(running.page);
    await shell.tabs().first().click();
    await expect.poll(() => shell.queryEditor().text()).toContain('kept_draft');
  } finally {
    await closeApp(running.app);
  }
});

// Hunt 8 F1: an open transaction lives only in its session, which quitting ends, so quitting asks how to end it, as
// closing its tab does. Keep open keeps the app running and the transaction open; Commit and quit commits before the
// app exits.
test('quitting asks about an open transaction first', { tag: ['@APP-2', '@SQL-11'] }, async ({ dataDir }) => {
  const appDir = path.join(dataDir, 'app');
  let running = await launchWith(appDir);
  let connectionId: string | undefined;
  try {
    const core = reconnectingCoreClient(running.page);
    connectionId = (await openSqlite(running.page, core, pathPicker(running.app, running.page))).id;
    const { shell } = pagesFor(running.page);
    const editor = await newQuery(running.page);
    await editor.type("BEGIN; UPDATE suite_customers SET name = 'Quit commit' WHERE id = 1;");
    await editor.runAll();
    await expect(shell.queryToolbar('transaction')).toHaveText(/Transaction open/);
    core.close();

    const quit = () => running.app.evaluate(({ app }) => app.quit());
    await quit();
    const dialog = running.page.getByTestId('query.closeTransaction');
    await expect(dialog).toContainText('Quit with an open transaction?');
    await running.page.getByTestId('query.closeTransaction.cancel').click();
    await expect(dialog).toBeHidden();
    expect(running.app.process().exitCode).toBeNull();
    await expect(shell.queryToolbar('transaction')).toHaveText(/Transaction open/);

    const exited = new Promise((resolve) => running.app.process().once('exit', resolve));
    await quit();
    await running.page.getByTestId('query.closeTransaction.commit').click();
    await exited;
  } finally {
    await closeApp(running.app);
  }

  if (connectionId === undefined) throw new Error('The first run opened no connection');
  running = await launchWith(appDir, { welcome: false });
  try {
    const core = reconnectingCoreClient(running.page);
    expect(await querySql(core, connectionId, 'SELECT name FROM suite_customers WHERE id = 1')).toEqual([
      ['Quit commit'],
    ]);
    core.close();
  } finally {
    await closeApp(running.app);
  }
});

test('tabs can be reordered and closed in bulk', { tag: ['@APP-2'] }, async ({ page, core, pick }) => {
  await openSqlite(page, core, pick);
  const { shell, explorer } = pagesFor(page);
  for (const table of ['suite_customers', 'suite_orders']) await explorer.open(table);
  await newQuery(page);
  await newQuery(page);
  await expect(shell.tabs()).toHaveCount(4);
  const before = await shell.tabIds();

  await shell.dragTab(shell.tabs().nth(3), shell.tabs().nth(0));
  await expect.poll(() => shell.tabIds()).not.toEqual(before);
  expect((await shell.tabIds()).sort()).toEqual([...before].sort());

  await shell.tabMenu(shell.tabs().nth(1), 'closeToRight');
  await expect(shell.tabs()).toHaveCount(2);
  await shell.tabMenu(shell.tabs().nth(0), 'closeOthers');
  await expect(shell.tabs()).toHaveCount(1);
});

test(
  'tabs are restored on restart, and each window remembers its layout',
  { tag: ['@APP-2'] },
  async ({ dataDir }) => {
    const appDir = path.join(dataDir, 'app');
    const bounds = { x: 80, y: 60, width: 1000, height: 700 };
    let running = await launchWith(appDir);
    let quit = false;
    try {
      const core = reconnectingCoreClient(running.page);
      await sqliteConnection(core, pathPicker(running.app, running.page), { name: 'restore' });
      await reloadApp(running.page);
      await openSaved(running.page, 'restore');
      await newQuery(running.page);
      await newQuery(running.page);
      // The window saves its workspace at most every 500 ms: wait until the core has both tabs.
      const windowId = await running.page.evaluate(
        () => (window as unknown as { suite: { windowId: string } }).suite.windowId,
      );
      await expect
        .poll(
          async () =>
            (JSON.stringify(await core.workspace.load({ windowId })).match(/"pinned":/g) ?? []).length,
        )
        .toBe(2);
      await running.app.evaluate(
        ({ BrowserWindow }, rect) => BrowserWindow.getAllWindows()[0]?.setBounds(rect),
        bounds,
      );
      core.close();
      // Quit as the user does (Mod+Q), not by closing the window, which forgets it.
      const closed = running.app.waitForEvent('close');
      await running.app.evaluate(({ app }) => app.quit());
      await closed;
      quit = true;
    } finally {
      if (!quit) await closeApp(running.app);
    }
    running = await launchWith(appDir, { welcome: false });
    try {
      // The app opens on Home (home design H4); the restored tabs are behind it.
      await pagesFor(running.page).home.leave();
      await expect(pagesFor(running.page).shell.tabs()).toHaveCount(2);
      const restored = await running.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getBounds(),
      );
      expect(restored).toEqual(bounds);
    } finally {
      await closeApp(running.app);
    }
  },
);

test(
  'themes system, light and dark; editor fonts; compact and comfortable densities',
  { tag: ['@APP-3', '@APP-8'] },
  async ({ page, core, pick }) => {
    await openSqlite(page, core, pick);
    const { settings, explorer, grid } = pagesFor(page);
    const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));

    await settings.open();
    await settings.section('appearance');
    await settings.select('appearance.theme', 'dark');
    await expect.poll(dark).toBe(true);
    await settings.select('appearance.theme', 'light');
    await expect.poll(dark).toBe(false);
    await page.emulateMedia({ colorScheme: 'dark' });
    await settings.select('appearance.theme', 'system');
    await expect.poll(dark).toBe(true);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(dark).toBe(false);

    await settings.section('editor');
    await settings.setText('editor.fontSize', '20');
    await settings.setText('editor.fontFamily', 'Courier New');
    await settings.close();
    const editor = await newQuery(page);
    await expect.poll(async () => (await editor.font()).size).toBe('20px');
    expect((await editor.font()).family).toContain('Courier New');

    await explorer.open('suite_customers');
    await grid.waitForRows();
    const compact = (await grid.metrics(0, 'name')).rowHeight;
    await core.settings.set({ key: 'appearance.density', value: 'comfortable' });
    await expect.poll(async () => (await grid.metrics(0, 'name')).rowHeight).toBeGreaterThan(compact);
  },
);

test(
  'grid fonts follow the settings',
  {
    tag: ['@APP-3'],
  },
  async ({ page, core, pick }) => {
    await openSqlite(page, core, pick);
    const { explorer, grid } = pagesFor(page);
    await core.settings.set({ key: 'grid.fontSize', value: 18 });
    await explorer.open('suite_customers');
    await grid.waitForRows();
    await expect.poll(async () => (await grid.metrics(0, 'name')).fontSize, { timeout: 5_000 }).toBe('18px');
  },
);

test(
  'keyboard-first: the command palette runs commands and shows their shortcuts',
  { tag: ['@APP-4'] },
  async ({ page, core, pick }) => {
    await openSqlite(page, core, pick);
    const { shell } = pagesFor(page);
    const items = await shell.paletteItems('New query');
    await expect(items.filter({ hasText: 'New query' }).first()).toContainText(/⌘T|Ctrl\+T/);
    await page.keyboard.press('Enter');
    await expect(shell.tabs()).toHaveCount(1);
    for (const command of ['Toggle sidebar', 'Close all tabs', 'Format', 'Explain', 'Back up', 'Settings'])
      await expect((await shell.paletteItems(command)).first(), command).toBeVisible();
    await page.keyboard.press('Escape');
  },
);

test(
  'every action is a command: connection, tab and diagnostics actions are in the palette',
  { tag: ['@APP-4'] },
  async ({ page, core, pick }) => {
    await openSqlite(page, core, pick);
    const { shell } = pagesFor(page);
    for (const command of [
      'New connection group',
      'Export connections',
      'Copy diagnostics',
      'Close connection',
    ])
      await expect((await shell.paletteItems(command)).first(), command).toBeVisible();
    await page.keyboard.press('Escape');
    // And they run: duplicate the open connection from the palette.
    await shell.runCommand('Duplicate connection', 'connections.duplicate');
    await expect
      .poll(async () => (await core.connections.list()).connections.map((c) => c.name).sort())
      .toEqual(['shop', 'shop copy']);
  },
);

test(
  'a native application menu runs commands; on Windows and Linux Alt shows the hidden menu bar',
  { tag: ['@APP-5'] },
  async ({ page, core, pick, mainHook }) => {
    await openSqlite(page, core, pick);
    const windowId = await page.evaluate(
      () => (window as unknown as { suite: { windowId: string } }).suite.windowId,
    );
    const item = await mainHook('menuItem', 'query.newTab', windowId);
    expect(item?.label).toMatch(/New query/i);
    expect(item?.accelerator).toMatch(/T$/);
    await mainHook('clickMenuItem', 'query.newTab', windowId);
    await expect(pagesFor(page).shell.tabs()).toHaveCount(1);
    if (process.platform !== 'darwin') expect(await mainHook('menuBarAutoHide', windowId)).toBe(true);
  },
);

test(
  'auto-update can be set to the stable or beta channel, or turned off',
  { tag: ['@APP-6', '@APP-8'] },
  async ({ page, core }) => {
    const { settings } = pagesFor(page);
    await settings.open();
    await settings.section('general');
    await settings.select('updates.channel', 'beta');
    await expect.poll(async () => (await core.settings.get())['updates.channel']).toBe('beta');
    await settings.control('updates.autoCheck').click();
    await expect.poll(async () => (await core.settings.get())['updates.autoCheck']).toBe(false);
    await settings.close();
  },
);

test.describe('privacy', () => {
  test.use({ requires: ['postgres'] });

  test(
    'no telemetry, logs never hold a secret, and Copy diagnostics gives text for a bug report',
    { tag: ['@APP-7'] },
    async ({ page, core, dataDir }) => {
      const remote: string[] = [];
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (!['file:', 'devtools:', 'data:', 'blob:'].includes(url.protocol) && url.hostname !== 'localhost')
          remote.push(request.url());
      });
      await core.settings.set({ key: 'privacy.logLevel', value: 'debug' });
      const endpoint = await databaseEndpoint('postgres');
      if (!endpoint) throw new Error('No Postgres endpoint.');
      const canary = `log-canary-${Date.now()}`;
      await saveConnection(
        core,
        draft('postgres', {
          name: 'leaky',
          host: endpoint.host,
          port: endpoint.port,
          user: endpoint.user,
          database: 'postgres',
          secrets: { dbPassword: canary },
          secretPolicy: { dbPassword: 'store' },
        }),
      );
      await reloadApp(page);
      const { welcome, settings } = pagesFor(page);
      await welcome.connect('leaky');
      await expect(welcome.openingError()).toBeVisible({ timeout: 30_000 });

      const logs = path.join(dataDir, 'logs');
      const text = readdirSync(logs)
        .map((file) => readFileSync(path.join(logs, file), 'utf8'))
        .join('\n');
      expect(text.length).toBeGreaterThan(0);
      expect(text).not.toContain(canary);

      await reloadApp(page);
      const copied = await recordClipboard(page);
      await settings.open();
      await settings.copyDiagnostics();
      await expect.poll(async () => (await copied()).at(-1) ?? '').toMatch(/App .*contract/);
      expect((await copied()).at(-1)).not.toContain(canary);
      expect(remote).toEqual([]);
    },
  );
});

test('the settings UI covers every setting', { tag: ['@APP-8'] }, async ({ page, core }) => {
  const { settings } = pagesFor(page);
  // Keys with no editor yet: the same list as ALLOWED_GAPS in the unit coverage test
  // (packages/app/src/features/settings/__tests__/coverage.test.ts), which says why for each.
  const notYetEditable = new Set([
    'labs.projects',
    'protection.confirmTags',
    'monitor.focusedSeconds',
    'monitor.backgroundMinutes',
    'monitor.concurrency',
    'monitor.maxSessions',
    'monitor.logs.retentionDays',
    'monitor.logs.maxMiB',
    'monitor.logs.accessLines',
    'monitor.notifications.perServerPerHour',
    'monitor.rules',
    'monitor.vulnerabilityData',
    'monitor.endOfLifeData',
    'monitor.vulns.source',
    'monitor.vulns.osFixableOnly',
    'monitor.vulns.alertDev',
  ]);
  const keys = Object.keys(await core.settings.get())
    .filter((key) => !notYetEditable.has(key))
    .sort();
  await settings.open();
  expect(await settings.keysShown()).toEqual(expect.arrayContaining(keys));
  // Search finds settings by name.
  await expect((await settings.find('tab size')).first()).toHaveAttribute(
    'data-setting-key',
    'editor.tabSize',
  );
});

test('settings search finds the Safety section', { tag: ['@APP-8'] }, async ({ page }) => {
  const { settings } = pagesFor(page);
  await settings.open();
  expect(await settings.foundKeys('typed confirmation')).toContain('safety.typedConfirmationForProduction');
});

test(
  'the core restarts after a crash; open tabs and drafts are kept',
  { tag: ['@APP-9'] },
  async ({ page, core, pick, mainHook }) => {
    await openSqlite(page, core, pick);
    const editor = await newQuery(page);
    await editor.type('SELECT 1 AS before_crash');
    const pid = await mainHook('corePid');
    await mainHook('crashCore');
    await expect.poll(() => mainHook('corePid'), { timeout: 30_000 }).not.toBe(pid);
    await expect
      .poll(() => mainHook('coreDriverCount').catch(() => 0), { timeout: 30_000 })
      .toBeGreaterThan(0);
    const { shell } = pagesFor(page);
    await expect(shell.tabs()).toHaveCount(1);
    await expect.poll(() => shell.queryEditor().text()).toContain('before_crash');
  },
);

test(
  'after a core crash the connection reopens when next used',
  {
    tag: ['@APP-9'],
  },
  async ({ page, core, pick, mainHook }) => {
    await openSqlite(page, core, pick);
    const editor = await newQuery(page);
    await editor.type('SELECT 7 AS after_crash');
    const pid = await mainHook('corePid');
    await mainHook('crashCore');
    await expect.poll(() => mainHook('corePid'), { timeout: 30_000 }).not.toBe(pid);
    await expect
      .poll(() => mainHook('coreDriverCount').catch(() => 0), { timeout: 30_000 })
      .toBeGreaterThan(0);
    await editor.run();
    const { shell } = pagesFor(page);
    await expect.poll(() => shell.resultGrid().cellText(0, 'after_crash'), { timeout: 10_000 }).toBe('7');
  },
);
