import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import { pagesFor } from '../pages';
import { databaseEndpoint, draft, saveConnection, sqliteConnection } from '../seed/connections';
import {
  closeApp,
  launchWith,
  newQuery,
  openNewWindow,
  openSaved,
  openSqlite,
  recordClipboard,
} from './helpers';

// The application (00 §4 APP-2…9; APP-1 is in connections.spec.ts) and several connections at once (CONN-8).

test(
  'several connections at once, one per window, each with many tabs',
  { tag: ['@CONN-8'] },
  async ({ page, app, core, dataDir }) => {
    await sqliteConnection(core, dataDir, { name: 'one' });
    await sqliteConnection(core, dataDir, { name: 'two' });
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
  async ({ page, app, core, dataDir }) => {
    await sqliteConnection(core, dataDir, { name: 'elsewhere' });
    await reloadApp(page);
    const opened = app.waitForEvent('window');
    await pagesFor(page).welcome.rowMenu('elsewhere', 'connections.openInNewWindow');
    const second = await opened;
    await expect(pagesFor(second).explorer.connectionName).toHaveText('elsewhere', { timeout: 15_000 });
  },
);

test('tabs can be reordered and closed in bulk', { tag: ['@APP-2'] }, async ({ page, core, dataDir }) => {
  await openSqlite(page, core, dataDir);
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
      await sqliteConnection(core, dataDir, { name: 'restore' });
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
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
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
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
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
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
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
  async ({ page, core, dataDir }) => {
    await openSqlite(page, core, dataDir);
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
  async ({ page, core, dataDir, mainHook }) => {
    await openSqlite(page, core, dataDir);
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
  // Keys with no editor yet, as in the unit coverage test's allowed gaps.
  const notYetEditable = new Set([
    'labs.projects',
    'appearance.lightTheme', // theme cards arrive with WP 9.2
    'appearance.darkTheme',
    'code.timeoutSeconds', // the code applet's settings section arrives with WP 8.4
    'code.phpBinary',
    'protection.confirmTags', // retired by WP 11.3 (suite principles F3): migrated into safety.ladder, kept so old settings files load
    'editor.keyBindings', // the Editor section's control arrives with WP 10.3 (database 1.x)
    'code.lens.slowQueryMs', // 8.8a (code C8a) adds it to the code section
    'code.history.maxRuns', // 8.8b (code C8b) adds it to the code section
    'code.history.keepOutput',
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
  async ({ page, core, dataDir, mainHook }) => {
    await openSqlite(page, core, dataDir);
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
  async ({ page, core, dataDir, mainHook }) => {
    await openSqlite(page, core, dataDir);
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
