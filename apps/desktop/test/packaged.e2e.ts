import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';

import { appEnv } from './app-env';

const dist = path.resolve(__dirname, '../dist');

/** The unpacked app electron-builder leaves next to the installer. */
function packagedExecutable(): string {
  const candidates =
    process.platform === 'darwin'
      ? ['mac-arm64', 'mac', 'mac-universal'].map((dir) =>
          path.join(dist, dir, 'FreeTable.app', 'Contents', 'MacOS', 'FreeTable'),
        )
      : process.platform === 'win32'
        ? ['win-unpacked', 'win-arm64-unpacked'].map((dir) => path.join(dist, dir, 'freetable.exe'))
        : ['linux-unpacked', 'linux-arm64-unpacked'].map((dir) => path.join(dist, dir, 'freetable'));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found)
    throw new Error(`No packaged app found; run "pnpm package" first. Looked for:\n${candidates.join('\n')}`);
  return found;
}

test('the packaged app loads better-sqlite3 in the core and answers the renderer', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'freetable-packaged-'));
  const app = await electron.launch({ executablePath: packagedExecutable(), env: appEnv(dataDir) });
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('core-status')).toHaveText('core: pong from @freetable/core');
    await expect(page.getByTestId('sqlite-status')).toHaveText(/^sqlite: ok 3\.\d+\.\d+$/);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
