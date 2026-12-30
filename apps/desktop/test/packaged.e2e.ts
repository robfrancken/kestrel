import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';
import { brand } from '@suite/brand';
import { CONTRACT_VERSION, type ConnectionDraft, type TestResult } from '@suite/contracts';

import { installCli } from '../src/main/cli-install';
import { appEnv } from './app-env';
import { mainHook } from './launch';
import { expectCoreReachable, expectShellOrPendingCore } from './renderer-checks';

/**
 * A local build is signed afresh each time, so on a machine where the installed app made its Keychain item, macOS asks
 * whether the new build may read it, and safeStorage waits on that prompt with the app frozen. Chromium's mock
 * keychain keeps the run off the user's Keychain.
 */
const MOCK_KEYCHAIN = ['--use-mock-keychain'];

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

// WP 5.4: duckdb.node loads libduckdb from its own folder, so the binding package must leave the asar, and a build
// carries only its own platform and arch's.
test("ships DuckDB's binding outside the asar, beside its library, for this build's arch only", () => {
  const executable = packagedExecutable();
  const resources =
    process.platform === 'darwin'
      ? path.resolve(path.dirname(executable), '../Resources')
      : path.join(path.dirname(executable), 'resources');
  const arch = /arm64/.test(executable) ? 'arm64' : process.platform === 'darwin' ? 'x64' : process.arch;
  const own = `node-bindings-${process.platform}-${arch}`;
  const library = { darwin: 'libduckdb.dylib', win32: 'duckdb.dll', linux: 'libduckdb.so' }[
    process.platform as 'darwin' | 'win32' | 'linux'
  ];
  const duckdb = path.join(resources, 'app.asar.unpacked', 'node_modules', '@duckdb');
  expect(existsSync(path.join(duckdb, own, 'duckdb.node'))).toBe(true);
  expect(existsSync(path.join(duckdb, own, library))).toBe(true);
  expect(readdirSync(duckdb).filter((name) => name.startsWith('node-bindings-'))).toEqual([own]);
});

test('the packaged app runs the Vue renderer and loads better-sqlite3 in the core, which answers it', async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-packaged-'));
  const fileDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'packaged-file-')));
  const app = await electron.launch({
    args: MOCK_KEYCHAIN,
    executablePath: packagedExecutable(),
    env: appEnv(dataDir, { testBuild: true }),
  });
  try {
    const page = await app.firstWindow();
    await expectShellOrPendingCore(page);
    // The core loads better-sqlite3 before it serves anything (core-entry.ts), so an answer proves both.
    await expectCoreReachable(page);
    // WP 1.3: a SQLite session runs in a worker thread inside the core's utility process, loaded from the asar. The core
    // opens a SQLite file only where the user chose it in main's dialog, never in the app's own folders, which include
    // any <tmp>/suite-* folder (ROB-89, ROB-121), and a test of a file that isn't there yet answers without opening it:
    // so the file (empty, which SQLite reads as a new database) goes in a folder of its own, main's open dialog is
    // answered with it and the page picks it, as the user would.
    const file = path.join(fileDir, 'packaged.sqlite');
    writeFileSync(file, '');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [filePath] });
    }, file);
    const picked = await page.evaluate(() =>
      (
        window as unknown as { suite: { dialogs: { openFile(opts: unknown): Promise<string[] | null> } } }
      ).suite.dialogs.openFile({ grant: 'database' }),
    );
    expect(picked).toEqual([file]);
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
    rmSync(fileDir, { recursive: true, force: true });
  }
});

/** The bundled command-line launcher (CONN-10): Resources/bin/<executable> on macOS, resources\\bin\\<executable>.cmd on Windows. */
function packagedLauncher(executable: string): string {
  return process.platform === 'darwin'
    ? path.resolve(executable, '../../Resources/bin', brand.executableName)
    : path.join(path.dirname(executable), 'resources', 'bin', `${brand.executableName}.cmd`);
}

test('the installed command-line tool hands a connection URL to the running app, which opens the prefilled form', async () => {
  test.skip(
    process.platform === 'linux',
    'the deb and rpm packages link /usr/bin/<executable> to the app itself',
  );
  test.setTimeout(180_000);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-packaged-cli-'));
  const executable = packagedExecutable();
  const launcher = packagedLauncher(executable);
  expect(existsSync(launcher)).toBe(true);
  const app = await electron.launch({
    args: MOCK_KEYCHAIN,
    executablePath: executable,
    env: appEnv(dataDir, { testBuild: true }),
  });
  try {
    const page = await app.firstWindow();
    await expectCoreReachable(page);
    const url = 'postgres://me@db.example.com:5433/sales';
    let result;
    if (process.platform === 'darwin') {
      expect(statSync(launcher).mode & 0o111).not.toBe(0);
      const [windowId] = await mainHook(app, 'windowIds');
      expect(await mainHook(app, 'menuItem', 'app.cli.install', windowId ?? '')).toMatchObject({
        enabled: true,
      });
      // As "Install Command-Line Tool…" would, into a folder of the test's own.
      const installed = await installCli({
        launcher,
        name: brand.executableName,
        dirs: [path.join(dataDir, 'bin')],
      });
      result = spawnSync(installed.path, [url], { env: appEnv(dataDir), timeout: 30_000 });
    } else {
      result = spawnSync('cmd.exe', ['/d', '/c', launcher, url], { env: appEnv(dataDir), timeout: 30_000 });
    }
    expect(result.status).toBe(0);
    await expect(page.getByTestId('connections.form')).toBeVisible();
    await expect(page.getByTestId('connections.form.field.host')).toHaveValue('db.example.com');
    await expect(page.getByTestId('connections.form.field.database')).toHaveValue('sales');
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
