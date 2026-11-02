import { existsSync } from 'node:fs';

import { e2eWindowMode, expect, test } from '../fixtures/app';

// The launcher fixture (WP 2.9 item 1): an isolated data directory, a test build, the welcome view interactive,
// and a typed core client for seeding and assertions. Its windows stay hidden unless SUITE_TEST_WINDOWS says otherwise.

test.describe.serial('the data directory', () => {
  let previousDataDir = '';

  test('is fresh, and the app runs with it and SUITE_TEST=1', async ({ app, dataDir }) => {
    previousDataDir = dataDir;
    expect(existsSync(dataDir)).toBe(true);
    const env = await app.evaluate(() => ({
      dataDir: process.env['SUITE_DATA_DIR'],
      testBuild: process.env['SUITE_TEST'],
    }));
    expect(env).toEqual({ dataDir, testBuild: '1' });
  });

  test('is removed after the test', () => {
    expect(previousDataDir).not.toBe('');
    expect(existsSync(previousDataDir)).toBe(false);
  });
});

test('shows the windows only as SUITE_TEST_WINDOWS says, hidden by default', async ({ app, page }) => {
  const mode = e2eWindowMode();
  expect(await app.evaluate(() => process.env['SUITE_TEST_WINDOWS'])).toBe(mode);
  const state = await app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    return { visible: window?.isVisible(), focused: window?.isFocused() };
  });
  expect(state.visible).toBe(mode !== 'hidden');
  // Whether a shown window has focus is up to the OS; the other modes never take it, nor make the app active.
  if (mode !== 'shown') {
    expect(state.focused).toBe(false);
    if (process.platform === 'darwin')
      expect(await app.evaluate(({ app: electronApp }) => electronApp.isActive())).toBe(false);
  }
  // A hidden window still renders, so screenshots, videos and traces work.
  expect((await page.screenshot()).byteLength).toBeGreaterThan(0);
});

test('waits for the welcome view to be interactive', async ({ page }) => {
  const marks = await page.evaluate(() => performance.getEntriesByName('welcome-interactive').length);
  expect(marks).toBe(1);
  await expect(page.getByTestId('shell.welcome')).toBeVisible();
});

test('exposes a typed core client that answers app.info', async ({ core, dataDir }) => {
  const info = await core.app.info();
  expect(info.appVersion).toMatch(/^\d+\.\d+\.\d+/);
  expect(info.dataDir).toBe(dataDir);
  const drivers = await core.drivers.list();
  expect(drivers.map((driver) => driver.engine).sort()).toEqual([
    'clickhouse',
    'cockroachdb',
    'duckdb',
    'libsql',
    'mariadb',
    'mysql',
    'postgres',
    'redshift',
    'sqlite',
    'sqlserver',
  ]);
});

test('the main process hooks answer through mainHook', async ({ page, mainHook }) => {
  await expect(page.getByTestId('shell.root')).toBeVisible();
  const metrics = await mainHook('appMetrics');
  expect(metrics.map((metric) => metric.type)).toEqual(expect.arrayContaining(['Browser', 'Tab']));
});

test('runs the packaged app when E2E_PACKAGED=1, the built one otherwise', async ({ app }) => {
  const packaged = await app.evaluate(({ app: electronApp }) => electronApp.isPackaged);
  expect(packaged).toBe(process.env['E2E_PACKAGED'] === '1');
});
