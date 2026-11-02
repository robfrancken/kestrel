import { expect, test, type Page } from '@playwright/test';
import type { PreloadApi } from '@suite/contracts';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';

// WP 1.8 item 5 and acceptance criteria 1, 2, 3 (window side) and 8: the preload exposes exactly PreloadApi as
// window.suite, the shell runs in the window, and windows reach the core over their own ports.

declare global {
  interface Window {
    suite: PreloadApi;
    suiteTest?: {
      coreStatus(): string | null;
      mountError(): string | null;
      drivers(): Promise<string[]>;
      crashCore(): Promise<void>;
    };
    restarts?: number;
    marker?: string;
  }
}

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => window.suiteTest !== undefined);
}

/** True while the core can't serve the shell's startup calls (settings.get lands with WP 1.7). */
async function shellBlockedByCore(page: Page): Promise<boolean> {
  await page.waitForFunction(
    () => window.suiteTest?.coreStatus() !== null || window.suiteTest?.mountError() !== null,
  );
  return (await page.evaluate(() => window.suiteTest?.mountError())) === 'UNSUPPORTED';
}

test('window.suite has exactly the PreloadApi keys and nothing privileged leaks', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await ready(page);
    const shape = await page.evaluate(() => {
      const keys = (value: object): string[] => Object.keys(value).sort();
      const api = window.suite as unknown as Record<string, unknown>;
      return {
        top: keys(api),
        versions: keys(api['versions'] as object),
        dialogs: keys(api['dialogs'] as object),
        shell: keys(api['shell'] as object),
        menu: keys(api['menu'] as object),
        window: keys(api['window'] as object),
        frozen: Object.isFrozen(api) && Object.isFrozen(api['dialogs']),
        globals: ['ipcRenderer', 'require', 'process', 'electron', 'suiteBootstrap'].filter(
          (name) => name in window,
        ),
      };
    });
    expect(shape).toEqual({
      top: [
        'connectCore',
        'dialogs',
        'isTestBuild',
        'menu',
        'onCoreRestart',
        'platform',
        'shell',
        'versions',
        'window',
        'windowId',
      ],
      versions: ['app', 'chrome', 'electron', 'node'],
      dialogs: ['openDirectory', 'openFile', 'saveFile'],
      shell: ['openExternal', 'showItemInFolder'],
      menu: ['onCommand', 'setModel'],
      window: ['close', 'newWindow', 'onOpenRequest', 'setAccent', 'setBackground', 'setTitle'],
      frozen: true,
      globals: [],
    });
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('window.suite carries the window id, platform and versions', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await ready(page);
    const [id] = await mainHook(app, 'windowIds');
    const info = await page.evaluate(() => ({
      windowId: window.suite.windowId,
      platform: window.suite.platform,
      versions: window.suite.versions,
      isTestBuild: window.suite.isTestBuild,
    }));
    const expected = await app.evaluate(({ app: electronApp }) => ({
      app: electronApp.getVersion(),
      electron: process.versions.electron,
      platform: process.platform,
    }));
    expect(info.windowId).toBe(id);
    expect(info.platform).toBe(expected.platform);
    expect(info.versions.app).toBe(expected.app);
    expect(info.versions.electron).toBe(expected.electron);
    expect(info.isTestBuild).toBe(true);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('isTestBuild is false and test hooks are absent without SUITE_TEST=1', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir, { testBuild: false });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => typeof window.suite === 'object');
    await page.waitForLoadState('load');
    expect(await page.evaluate(() => window.suite.isTestBuild)).toBe(false);
    expect(
      await page.evaluate(() => ['suiteTest', 'suiteTestHooks'].filter((name) => name in window)),
    ).toEqual([]);
    expect(await app.evaluate(() => 'suiteMainTest' in globalThis)).toBe(false);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the renderer reaches the core: drivers.list over the real port', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await ready(page);
    expect((await page.evaluate(() => window.suiteTest?.drivers()))?.sort()).toEqual([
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
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the window shows the app shell and its core client is ready', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await ready(page);
    test.skip(
      await shellBlockedByCore(page),
      'The core answers settings.get with UNSUPPORTED until WP 1.7 lands.',
    );
    await expect(page.getByTestId('shell.root')).toBeVisible();
    await expect(page.getByTestId('shell.home')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.suiteTest?.coreStatus())).toBe('ready');
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('two windows each get their own port and call the core at the same time', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const first = await app.firstWindow();
    const secondPage = app.waitForEvent('window');
    await mainHook(app, 'newWindow', {});
    const second = await secondPage;
    await Promise.all([ready(first), ready(second)]);
    const ids = await Promise.all([first, second].map((page) => page.evaluate(() => window.suite.windowId)));
    expect(new Set(ids).size).toBe(2);
    const results = await Promise.all(
      [first, second, first, second].map((page) => page.evaluate(() => window.suiteTest?.drivers())),
    );
    for (const drivers of results) expect(drivers).toHaveLength(10);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('after a core crash every window gets onCoreRestart, re-handshakes and keeps its state', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await ready(page);
    const blocked = await shellBlockedByCore(page);
    await page.evaluate(() => {
      window.marker = 'kept';
      window.restarts = 0;
      window.suite.onCoreRestart(() => (window.restarts = (window.restarts ?? 0) + 1));
    });
    await page.evaluate(() => window.suiteTest?.crashCore());
    await expect.poll(() => page.evaluate(() => window.restarts)).toBe(1);
    // The window was not reloaded: page state (and with it the shell's tabs) survives.
    expect(await page.evaluate(() => window.marker)).toBe('kept');
    expect(await page.evaluate(() => window.suiteTest?.drivers())).toHaveLength(10);
    if (!blocked) await expect.poll(() => page.evaluate(() => window.suiteTest?.coreStatus())).toBe('ready');
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the preload rejects bad arguments before they reach the main process', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await ready(page);
    const errors = await page.evaluate(async () => {
      const api = window.suite as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>;
      const attempt = async (call: () => unknown): Promise<string> => {
        try {
          await call();
          return 'accepted';
        } catch {
          return 'rejected';
        }
      };
      return [
        await attempt(() => api['shell']?.['openExternal']?.(42)),
        await attempt(() => api['shell']?.['showItemInFolder']?.({ path: '/' })),
        await attempt(() => api['menu']?.['setModel']?.({ menus: 'nope' })),
        await attempt(() => api['window']?.['setTitle']?.(['x'])),
        await attempt(() => api['window']?.['setAccent']?.('url(javascript:alert(1))')),
        await attempt(() => api['window']?.['setBackground']?.('var(--background)')),
        await attempt(() => api['window']?.['newWindow']?.({ connectionId: 7 })),
        await attempt(() => api['dialogs']?.['openFile']?.({ filters: [{ name: 'x', extensions: '*' }] })),
        await attempt(() => api['menu']?.['onCommand']?.('not a function')),
      ];
    });
    expect(errors).toEqual(Array(9).fill('rejected'));
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
