import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import type { MenuModel, PreloadApi } from '@suite/contracts';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';

// WP 1.8 items 6 and 7, acceptance criterion 7: native menus from MenuModel, dialogs and safe external links.

declare global {
  interface Window {
    suite: PreloadApi;
    received?: [string, unknown][];
  }
}

const model = (label: string): MenuModel => ({
  menus: [
    {
      id: 'app.file',
      label: 'File',
      items: [
        {
          type: 'command',
          commandId: 'test.hello',
          label,
          accelerator: 'CmdOrCtrl+Shift+K',
          enabled: true,
          args: { from: label },
        },
      ],
    },
  ],
});

/**
 * The app shell in the window sends its own MenuModel shortly after it starts (debounced). Wait for that first, so
 * it can't replace the test's model between `setModel` and the assertions.
 */
async function shellMenuReady(app: ElectronApplication, windowId: string): Promise<void> {
  await expect.poll(() => mainHook(app, 'menuItem', 'app.newWindow', windowId)).not.toBeNull();
}

async function sendModel(page: Page, label: string, app?: ElectronApplication): Promise<void> {
  await page.waitForFunction(() => typeof window.suite === 'object');
  if (app) {
    const windowId = await page.evaluate(() => window.suite.windowId);
    await shellMenuReady(app, process.platform === 'darwin' ? '' : windowId);
  }
  await page.evaluate((m) => {
    window.received = [];
    window.suite.menu.onCommand((commandId, args) => window.received?.push([commandId, args]));
    window.suite.menu.setModel(m);
  }, model(label));
}

async function withApp(run: (app: ElectronApplication, page: Page) => Promise<void>): Promise<void> {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await run(app, await app.firstWindow());
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
}

test('a MenuModel becomes native menu items, and a click reaches the window with onCommand', async () => {
  await withApp(async (app, page) => {
    await sendModel(page, 'Say hello', app);
    const [windowId] = await mainHook(app, 'windowIds');
    await expect
      .poll(() => mainHook(app, 'menuItem', 'test.hello', windowId ?? ''))
      .toEqual({ label: 'Say hello', accelerator: 'CmdOrCtrl+Shift+K', enabled: true });
    await mainHook(app, 'clickMenuItem', 'test.hello', windowId ?? '');
    await expect
      .poll(() => page.evaluate(() => window.received))
      .toEqual([['test.hello', { from: 'Say hello' }]]);
  });
});

test('the menu follows the focused window, and clicks go to it', async () => {
  test.skip(process.platform !== 'darwin', 'Only macOS has one application menu shared by every window.');
  await withApp(async (app, first) => {
    await sendModel(first, 'First', app);
    const secondPage = app.waitForEvent('window');
    const secondId = await mainHook(app, 'newWindow', {});
    const second = await secondPage;
    // A new window takes the focus, and the app menu, as it shows; a hidden test window gets the focus from the hook.
    await mainHook(app, 'focusWindow', secondId);
    await sendModel(second, 'Second', app);
    await mainHook(app, 'focusWindow', await first.evaluate(() => window.suite.windowId));
    await expect.poll(() => mainHook(app, 'menuItem', 'test.hello', '')).toMatchObject({ label: 'First' });
    await mainHook(app, 'focusWindow', secondId);
    await expect.poll(() => mainHook(app, 'menuItem', 'test.hello', '')).toMatchObject({ label: 'Second' });
    await mainHook(app, 'clickMenuItem', 'test.hello', '');
    await expect
      .poll(() => second.evaluate(() => window.received))
      .toEqual([['test.hello', { from: 'Second' }]]);
    expect(await first.evaluate(() => window.received)).toEqual([]);
  });
});

test('the platform chrome: macOS app menu, auto-hidden menu bars elsewhere', async () => {
  await withApp(async (app, page) => {
    await sendModel(page, 'Hello', app);
    const [windowId] = await mainHook(app, 'windowIds');
    if (process.platform === 'darwin') {
      const appMenu = await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.items[0]?.submenu?.items.map((item) => item.role ?? item.id ?? item.type),
      );
      expect(appMenu).toEqual(expect.arrayContaining(['about', 'settings.open', 'services', 'hide', 'quit']));
      expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items[0]?.label)).toBe(brand.name);
    } else {
      expect(await mainHook(app, 'menuBarAutoHide', windowId ?? '')).toBe(true);
    }
  });
});

test('dialogs return paths, or null when cancelled', async () => {
  await withApp(async (app, page) => {
    await page.waitForFunction(() => typeof window.suite === 'object');
    await app.evaluate(({ dialog }) => {
      const answers = [
        { canceled: false, filePaths: ['/tmp/one.sql', '/tmp/two.sql'] },
        { canceled: true, filePaths: [] },
        { canceled: false, filePaths: ['/tmp/dir'] },
      ];
      dialog.showOpenDialog = (() => Promise.resolve(answers.shift())) as typeof dialog.showOpenDialog;
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: '/tmp/out.csv' });
    });
    expect(await page.evaluate(() => window.suite.dialogs.openFile({ multiple: true }))).toEqual([
      '/tmp/one.sql',
      '/tmp/two.sql',
    ]);
    expect(await page.evaluate(() => window.suite.dialogs.openFile({}))).toBeNull();
    expect(await page.evaluate(() => window.suite.dialogs.openDirectory({ title: 'Pick' }))).toBe('/tmp/dir');
    expect(await page.evaluate(() => window.suite.dialogs.saveFile({ defaultPath: 'out.csv' }))).toBe(
      '/tmp/out.csv',
    );
  });
});

test('openExternal opens only https: and mailto:, and showItemInFolder reaches the shell', async () => {
  await withApp(async (app, page) => {
    await page.waitForFunction(() => typeof window.suite === 'object');
    await app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { opened: string[]; revealed: string[] };
      g.opened = [];
      g.revealed = [];
      shell.openExternal = (url: string) => {
        g.opened.push(url);
        return Promise.resolve();
      };
      shell.showItemInFolder = (path: string) => void g.revealed.push(path);
    });
    const outcomes = await page.evaluate(async () => {
      const results: string[] = [];
      for (const url of [
        'https://example.com/',
        'mailto:a@example.com',
        'http://example.com/',
        'file:///etc/hosts',
      ]) {
        try {
          await window.suite.shell.openExternal(url);
          results.push('opened');
        } catch {
          results.push('refused');
        }
      }
      window.suite.shell.showItemInFolder('/tmp/report.csv');
      return results;
    });
    expect(outcomes).toEqual(['opened', 'opened', 'refused', 'refused']);
    expect(await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual([
      'https://example.com/',
      'mailto:a@example.com',
    ]);
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { revealed: string[] }).revealed))
      .toEqual(['/tmp/report.csv']);
  });
});
