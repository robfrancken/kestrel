import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';
import { brand } from '@suite/brand';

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
    // A production build has DevTools off unless SUITE_DEBUG=1 (spec 01 §7).
    const [windowId] = await mainHook(app, 'windowIds');
    expect((await mainHook(app, 'webPreferences', windowId ?? '')).devTools).toBe(false);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
