import { expect, test } from '@playwright/test';

import { rendererCsp } from '../src/shared/csp';
import { freshDataDir, launch, mainHook, removeDataDir } from './launch';

// WP 1.8 item 9, acceptance criterion 6: every window is sandboxed and isolated, navigation is blocked, window.open
// sends https links to the system browser, and permission requests are denied.

test('every window is sandboxed, context-isolated, without Node, with web security', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await app.firstWindow();
    await mainHook(app, 'newWindow', {});
    await expect.poll(() => app.windows().length).toBe(2);
    const ids = await mainHook(app, 'windowIds');
    expect(ids).toHaveLength(2);
    for (const id of ids)
      expect(await mainHook(app, 'webPreferences', id)).toEqual({
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webSecurity: true,
        devTools: true,
        spellcheck: false,
      });
    // And in effect: the pages have no Node globals.
    for (const page of app.windows())
      expect(
        await page.evaluate(() =>
          ['require', 'process', 'module', 'Buffer'].filter((name) => name in globalThis),
        ),
      ).toEqual([]);
    expect(await mainHook(app, 'sandboxEnabled')).toBe(true);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('navigation away from the app is blocked', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('load');
    const before = page.url();
    await page.evaluate(() => {
      window.location.href = 'https://example.com/';
    });
    await page.waitForTimeout(500);
    expect(page.url()).toBe(before);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('window.open is denied; https links go to the system browser', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('load');
    await app.evaluate(({ shell }) => {
      const g = globalThis as unknown as { opened: string[] };
      g.opened = [];
      shell.openExternal = (url: string) => {
        g.opened.push(url);
        return Promise.resolve();
      };
    });
    const handles = await page.evaluate(() => [
      window.open('https://example.com/docs') === null,
      window.open('http://example.com/') === null,
      window.open('file:///etc/hosts') === null,
    ]);
    expect(handles).toEqual([true, true, true]);
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
      .toEqual(['https://example.com/docs']);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('permission requests are denied', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('load');
    const results = await page.evaluate(async () => {
      const notification = await Notification.requestPermission();
      const geolocation = (await navigator.permissions.query({ name: 'geolocation' })).state;
      let midi = 'granted';
      try {
        await (navigator as unknown as { requestMIDIAccess(): Promise<unknown> }).requestMIDIAccess();
      } catch (error) {
        midi = (error as Error).name;
      }
      return { notification, geolocation, midi };
    });
    // (getUserMedia is left out: on macOS it waits on the OS camera/microphone prompt before Electron asks the app.)
    expect(results).toEqual({ notification: 'denied', geolocation: 'denied', midi: 'NotAllowedError' });
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('the renderer reaches no outside host: its CSP stops a fetch (suite principles §3.3)', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await page.waitForLoadState('load');
    expect(
      await page.evaluate(() =>
        document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'),
      ),
    ).toBe(rendererCsp({ dev: false }));
    const outcome = await page.evaluate(async () => {
      const violation = new Promise<string>((resolve) =>
        document.addEventListener('securitypolicyviolation', (event) => resolve(event.effectiveDirective), {
          once: true,
        }),
      );
      const fetched = await fetch('https://example.com/').then(
        () => 'fetched',
        (error: unknown) => String(error),
      );
      return { fetched, directive: await violation };
    });
    expect(outcome.fetched).toContain('TypeError');
    expect(outcome.directive).toBe('connect-src');
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
