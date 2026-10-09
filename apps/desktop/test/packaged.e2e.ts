import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';
import { brand } from '@suite/brand';
import { CONTRACT_VERSION, type ConnectionDraft, type TestResult } from '@suite/contracts';

import { appEnv } from './app-env';
import { mainHook } from './launch';
import { expectCoreReachable, expectShellOrPendingCore } from './renderer-checks';

const dist = path.resolve(__dirname, '../dist');

/**
 * The unpacked app electron-builder leaves next to the installer.
 *
 * On macOS, electron-builder derives the `.app` bundle name (and the executable inside it) from
 * `executableName` when that's set in `electron-builder.config.mjs`, not from `productName` — so the
 * real bundle is `<brand.executableName>.app`, not `<brand.name>.app`. We try both spellings: the
 * lowercase one electron-builder actually produces today, and the product-name spelling in case
 * WP 3.4 renames the bundle when it adds icons and signing.
 */
function packagedExecutable(): string {
  const candidates =
    process.platform === 'darwin'
      ? ['mac-arm64', 'mac', 'mac-universal'].flatMap((dir) =>
          [`${brand.executableName}.app`, `${brand.name}.app`].map((bundle) =>
            path.join(dist, dir, bundle, 'Contents', 'MacOS', bundle.replace(/\.app$/, '')),
          ),
        )
      : process.platform === 'win32'
        ? ['win-unpacked', 'win-arm64-unpacked'].map((dir) =>
            path.join(dist, dir, `${brand.executableName}.exe`),
          )
        : ['linux-unpacked', 'linux-arm64-unpacked'].map((dir) => path.join(dist, dir, brand.executableName));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found)
    throw new Error(`No packaged app found; run "pnpm package" first. Looked for:\n${candidates.join('\n')}`);
  return found;
}

/** A new SQLite file, opened by `connections.test` over a raw core port: the driver's worker thread must start. */
const sqliteDraft = (file: string): ConnectionDraft => ({
  name: 'packaged sqlite',
  engine: 'sqlite',
  groupId: null,
  color: null,
  environment: 'local',
  safeMode: 'default',
  host: null,
  port: null,
  socketPath: null,
  database: null,
  user: null,
  file,
  ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
  ssh: null,
  options: { create: 'true' },
  secretPolicy: {},
});

test('the packaged app runs the Vue renderer and loads better-sqlite3 in the core, which answers it', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-packaged-'));
  const app = await electron.launch({
    executablePath: packagedExecutable(),
    env: appEnv(dataDir, { testBuild: true }),
  });
  try {
    const page = await app.firstWindow();
    await expectShellOrPendingCore(page);
    // The core loads better-sqlite3 before it serves anything (core-entry.ts), so an answer proves both.
    await expectCoreReachable(page);
    // WP 1.3: a SQLite session runs in a worker thread inside the core's utility process, loaded from the asar.
    const file = path.join(dataDir, 'packaged.sqlite');
    const result = await page.evaluate(
      async ({ draft, contractVersion }) => {
        const suite = (
          window as unknown as { suite: { connectCore(): Promise<MessagePort>; windowId: string } }
        ).suite;
        const port = await suite.connectCore();
        return new Promise<unknown>((resolve) => {
          port.onmessage = (event: MessageEvent<{ t: string; id?: number; ok?: boolean }>) => {
            if (event.data.t === 'res' && event.data.id === 1) {
              port.close();
              resolve(event.data);
            }
          };
          port.postMessage({ t: 'hello', contractVersion, role: 'client', windowId: suite.windowId });
          port.postMessage({ t: 'req', id: 1, method: 'connections.test', params: { draft } });
        });
      },
      { draft: sqliteDraft(file), contractVersion: CONTRACT_VERSION },
    );
    expect(result).toMatchObject({ ok: true, result: { ok: true } });
    expect((result as { result: TestResult }).result.serverVersion).toMatch(/^3\.\d+\.\d+/);
    expect(existsSync(file)).toBe(true);
    // A production build has DevTools off unless SUITE_DEBUG=1 (spec 01 §7).
    const [windowId] = await mainHook(app, 'windowIds');
    expect((await mainHook(app, 'webPreferences', windowId ?? '')).devTools).toBe(false);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
