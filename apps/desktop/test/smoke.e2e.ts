import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import { brand } from '@suite/brand';

import { appEnv } from './app-env';

const mainEntry = path.resolve(__dirname, '../out/main/index.js');

function freshDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'suite-smoke-'));
}

function launch(dataDir: string): Promise<ElectronApplication> {
  return electron.launch({ args: [mainEntry], env: appEnv(dataDir) });
}

async function expectCoreReachable(app: ElectronApplication): Promise<void> {
  const page = await app.firstWindow();
  await expect(page.getByTestId('core-status')).toHaveText('core: 4 drivers');
  for (const engine of ['postgres', 'mysql', 'mariadb', 'sqlite'])
    await expect(page.getByTestId(`driver-${engine}`)).toBeVisible();
}

test('the renderer reaches the core process over a MessagePort', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    await expectCoreReachable(app);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('the app takes its name from @suite/brand', async () => {
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await expect(page.getByTestId('app-name')).toHaveText(brand.name);
    await expect(page).toHaveTitle(brand.name);
    expect(await app.evaluate(({ app: electronApp }) => electronApp.getName())).toBe(brand.name);
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test('instances with different data directories run side by side', async () => {
  const dirs = [freshDataDir(), freshDataDir()];
  const apps = await Promise.all(dirs.map((dir) => launch(dir)));
  try {
    for (const app of apps) await expectCoreReachable(app);
  } finally {
    await Promise.all(apps.map((app) => app.close()));
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
});

test('a second instance with the same data directory exits and leaves the first running', async () => {
  const dataDir = freshDataDir();
  const first = await launch(dataDir);
  try {
    await expectCoreReachable(first);
    const { default: electronBinary } = (await import('electron')) as unknown as { default: string };
    const exitCode = await new Promise<number | null>((resolve) => {
      const second = spawn(electronBinary, [mainEntry], { env: appEnv(dataDir), stdio: 'ignore' });
      second.on('exit', (code) => resolve(code));
    });
    expect(exitCode).toBe(0);
    expect(first.windows()).toHaveLength(1);
  } finally {
    await first.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
