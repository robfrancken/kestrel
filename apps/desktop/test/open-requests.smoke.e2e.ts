import { spawn } from 'node:child_process';
import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import type { OpenRequest, PreloadApi } from '@suite/contracts';

import { appEnv } from './app-env';
import { freshDataDir, launch, mainEntry, mainHook, removeDataDir } from './launch';

// WP 1.8 item 8, acceptance criterion 5: argv and second-instance file paths become OpenRequests for the window.

declare global {
  interface Window {
    suite: PreloadApi;
    openRequests?: OpenRequest[];
  }
}

async function subscribe(page: Page): Promise<void> {
  await page.waitForFunction(() => typeof window.suite === 'object');
  await page.evaluate(() => {
    window.openRequests = [];
    window.suite.window.onOpenRequest((request) => window.openRequests?.push(request));
  });
}

test('a second instance launched with a file path delivers an OpenRequest to the existing window', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await subscribe(page);
    const file = path.join(dataDir, 'query.sql');
    const { default: electronBinary } = (await import('electron')) as unknown as { default: string };
    const exitCode = await new Promise<number | null>((resolve) => {
      const second = spawn(electronBinary, [mainEntry, file], { env: appEnv(dataDir), stdio: 'ignore' });
      second.on('exit', (code) => resolve(code));
    });
    expect(exitCode).toBe(0);
    await expect.poll(() => page.evaluate(() => window.openRequests)).toEqual([{ kind: 'file', path: file }]);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('a second instance launched with an app link delivers a url request to the existing window', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await subscribe(page);
    const link = `${brand.executableName}://shell/openTimeline?project=shop&env=production`;
    const { default: electronBinary } = (await import('electron')) as unknown as { default: string };
    const exitCode = await new Promise<number | null>((resolve) => {
      const second = spawn(electronBinary, [mainEntry, link], { env: appEnv(dataDir), stdio: 'ignore' });
      second.on('exit', (code) => resolve(code));
    });
    expect(exitCode).toBe(0);
    // A link from outside the app says so (contracts 2.50.0), whatever it says about itself.
    await expect
      .poll(() => page.evaluate(() => window.openRequests))
      .toEqual([{ kind: 'url', url: link, source: 'external' }]);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});

test('a request on the first launch waits until the window subscribes', async () => {
  const dataDir = freshDataDir();
  const url = 'postgres://me@db.example.com/app';
  const app = await launch(dataDir, { args: [url] });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => typeof window.suite === 'object');
    const [windowId] = await mainHook(app, 'windowIds');
    // The app shell subscribes on its own, and may do so before or after this test does; either way the request
    // must reach this window exactly once and never stay pending. (Checking "pending, then delivered" in two steps
    // raced with the shell's subscription.)
    await subscribe(page);
    await expect
      .poll(() => mainHook(app, 'openRequestDeliveries'))
      .toEqual([{ windowId, request: { kind: 'url', url, source: 'external' } }]);
    expect(await mainHook(app, 'pendingOpenRequests', windowId ?? '')).toEqual([]);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
