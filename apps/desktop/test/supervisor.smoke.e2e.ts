import { expect, test, type ElectronApplication, type Page } from '@playwright/test';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';
import { BUILTIN_ENGINES } from './renderer-checks';

// WP 1.8 item 2 and acceptance criterion 3 (main-process side): a crashed core restarts with backoff, and the 4th
// crash in 60 s shows the fatal screen. The window side (re-handshake, tabs kept) is in preload.smoke.e2e.ts.

/**
 * The running core's pid, once it has one. The supervisor reads 'running' as soon as it forks a core, before the
 * process has spawned and has a pid; killing it then does nothing (#66).
 */
async function runningCorePid(app: ElectronApplication, not?: number): Promise<number> {
  let pid = -1;
  const ready = async (): Promise<boolean> => {
    pid = await mainHook(app, 'corePid');
    return (await mainHook(app, 'coreState')) === 'running' && pid > 0 && pid !== not;
  };
  await expect.poll(ready, { timeout: 10_000 }).toBe(true);
  return pid;
}

/**
 * Crashes a running core and waits for its replacement to run. Waiting for 'running' alone could return before the
 * crash counted (the supervisor reads 'running' until the killed core's exit event arrives), and the next crash
 * would then land while it restarts and do nothing (#66): a new pid proves the restart.
 */
async function crashAndWait(app: ElectronApplication): Promise<void> {
  const before = await runningCorePid(app);
  await mainHook(app, 'crashCore');
  await runningCorePid(app, before);
}

async function fatalPage(app: ElectronApplication): Promise<Page> {
  const shown = async (): Promise<boolean> => {
    for (const page of app.windows()) if ((await page.getByTestId('fatal.screen').count()) > 0) return true;
    return false;
  };
  // Opening a new window under heavy load can take longer than the default 5 s.
  await expect.poll(shown, { timeout: 15_000 }).toBe(true);
  for (const page of app.windows()) if ((await page.getByTestId('fatal.screen').count()) > 0) return page;
  throw new Error('no fatal screen');
}

test('a crashed core restarts and answers again', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    const before = await runningCorePid(app);
    await crashAndWait(app);
    expect(await mainHook(app, 'corePid')).not.toBe(before);
    expect(await mainHook(app, 'coreDriverCount')).toBe(BUILTIN_ENGINES.length);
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
    expect(await mainHook(app, 'coreDriverCount')).toBe(BUILTIN_ENGINES.length);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('quitting shuts the core down gracefully', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  await app.firstWindow();
  const pid = await runningCorePid(app);
  const started = Date.now();
  await app.close();
  expect(Date.now() - started).toBeLessThan(5000);
  expect(() => process.kill(pid, 0)).toThrow();
  removeDataDir(dataDir);
});
