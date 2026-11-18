import { spawn } from 'node:child_process';

import { expect, test } from '@playwright/test';
import { brand } from '@suite/brand';

import { appEnv } from './app-env';
import { freshDataDir, launch, mainEntry, removeDataDir } from './launch';
import { expectCoreReachable, expectShellOrPendingCore } from './renderer-checks';

test('the window runs the app renderer, which reaches the core over a MessagePort', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await expectShellOrPendingCore(page);
    await expectCoreReachable(page);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the app takes its name from @suite/brand', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir, { testBuild: false });
  try {
    const page = await app.firstWindow();
    await expect(page).toHaveTitle(new RegExp(brand.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    expect(await app.evaluate(({ app: electronApp }) => electronApp.getName())).toBe(brand.name);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('instances with different data directories run side by side', async () => {
  const dirs = [freshDataDir(), freshDataDir()];
  const apps = await Promise.all(dirs.map((dir) => launch(dir)));
  try {
    for (const app of apps) await expectCoreReachable(await app.firstWindow());
  } finally {
    await Promise.all(apps.map((app) => app.close()));
    for (const dir of dirs) removeDataDir(dir);
  }
});

test('a second instance with the same data directory exits and leaves the first running', async () => {
  const dataDir = freshDataDir();
  const first = await launch(dataDir);
  try {
    await expectCoreReachable(await first.firstWindow());
    const { default: electronBinary } = (await import('electron')) as unknown as { default: string };
    const exitCode = await new Promise<number | null>((resolve) => {
      const second = spawn(electronBinary, [mainEntry], { env: appEnv(dataDir), stdio: 'ignore' });
      second.on('exit', (code) => resolve(code));
    });
    expect(exitCode).toBe(0);
    expect(first.windows()).toHaveLength(1);
  } finally {
    await first.close();
    removeDataDir(dataDir);
  }
});

test('styles the app components: Tailwind scans the app package, so the connection form fits the window', async () => {
  test.setTimeout(180_000);
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await expectCoreReachable(page);
    // The app opens on Home: ⌘⌥1 / Ctrl+Alt+1 leaves it for the first applet. With no connection yet its welcome view
    // is the first-run page (UI-12 item 3, board PatEmpty v2), whose Add a database opens the form.
    const home = page.getByTestId('shell.home');
    await expect(home).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Alt+1');
    await expect(home).toHaveCount(0);
    await page.getByTestId('connections.firstRun.add').click();
    const form = page.getByTestId('connections.form');
    await expect(form).toBeVisible();
    // The form is a page (UI-27, board NebAdd), taller than the window, in the welcome view's scrolling area: that area
    // fits the window and scrolls, and the page has the app's own page-panel padding, an @utility Tailwind emits only
    // when it finds the class in the app's sources. Both come from classes only the app uses.
    const area = page.getByTestId('connections.welcome');
    const box = await area.boundingBox();
    const height = await page.evaluate(() => window.innerHeight);
    expect(box?.y).toBeGreaterThanOrEqual(0);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(height);
    expect(await area.evaluate((element) => getComputedStyle(element).overflowY)).toBe('auto');
    expect(await form.evaluate((element) => getComputedStyle(element).paddingLeft)).toBe('32px');
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
