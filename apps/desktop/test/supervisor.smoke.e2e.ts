import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';

// WP 1.8 item 2 and acceptance criterion 3 (main-process side): a crashed core restarts with backoff, and the 4th
// crash in 60 s shows the fatal screen. The window side (re-handshake, tabs kept) is in preload.smoke.e2e.ts.

async function crashAndWait(app: ElectronApplication): Promise<void> {
  await mainHook(app, 'crashCore');
  await expect.poll(() => mainHook(app, 'coreState'), { timeout: 10_000 }).toBe('running');
}

async function fatalPage(app: ElectronApplication): Promise<Page> {
  await expect
    .poll(async () => {
      for (const page of app.windows()) if ((await page.getByTestId('fatal.screen').count()) > 0) return true;
      return false;
    })
    .toBe(true);
  for (const page of app.windows()) if ((await page.getByTestId('fatal.screen').count()) > 0) return page;
  throw new Error('no fatal screen');
}

test('a crashed core restarts and answers again', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    await expect.poll(() => mainHook(app, 'coreState')).toBe('running');
    const before = await mainHook(app, 'corePid');
    await crashAndWait(app);
    expect(await mainHook(app, 'corePid')).not.toBe(before);
    expect(await mainHook(app, 'coreDriverCount')).toBe(4);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the 4th crash in 60 s shows the fatal screen, whose Restart starts the core again', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const window = await app.firstWindow();
    await expect.poll(() => mainHook(app, 'coreState')).toBe('running');
    for (let crash = 0; crash < 3; crash++) await crashAndWait(app);
    await mainHook(app, 'crashCore');
    const fatal = await fatalPage(app);
    expect(await mainHook(app, 'coreState')).toBe('fatal');
    // The app windows survive the fatal screen.
    expect(window.isClosed()).toBe(false);

    await fatal.getByTestId('fatal.copyDiagnostics').click();
    await expect.poll(() => mainHook(app, 'clipboardText')).toContain('Core crashes: 4');

    const page = await fatalPage(app);
    await page.getByTestId('fatal.restart').click();
    await expect.poll(() => mainHook(app, 'coreState')).toBe('running');
    expect(await mainHook(app, 'coreDriverCount')).toBe(4);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('quitting shuts the core down gracefully', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  await app.firstWindow();
  await expect.poll(() => mainHook(app, 'coreState')).toBe('running');
  const pid = await mainHook(app, 'corePid');
  const started = Date.now();
  await app.close();
  expect(Date.now() - started).toBeLessThan(5000);
  expect(() => process.kill(pid, 0)).toThrow();
  removeDataDir(dataDir);
});
