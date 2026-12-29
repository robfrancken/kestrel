import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import {
  _electron as electron,
  test as base,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from '@playwright/test';
import { brand } from '@suite/brand';
import type { CoreClient } from '@suite/rpc';

import { WINDOW_MODES, type MainTestHooks, type WindowMode } from '../../apps/desktop/src/main/test-hooks';
import {
  detectAvailable,
  enforcedRequirements,
  requiredFromEnv,
  unmetRequirements,
  type Requirement,
} from '../requires';
import { testDatabases, type TestDatabases } from '../seed/databases';
import { attachLogs, collectAfterClose, collectFromRunningApp, startTrace, videoDir } from './artifacts';
import { reconnectingCoreClient } from './core-client';
import { freshDataDir, removeDataDir } from './data-dir';
import { pathPicker, type PickPaths } from './dialogs';

// The launcher (WP 2.9 item 1): the built app (`pnpm build`), or the packaged one with E2E_PACKAGED=1 (`pnpm
// package`), started per test with its own SUITE_DATA_DIR and SUITE_TEST=1, handed over once the welcome view is
// interactive. Its windows stay hidden, so a run doesn't take over the screen, unless SUITE_TEST_WINDOWS says otherwise.

const desktopDir = path.resolve(__dirname, '../../apps/desktop');

/** The main entry `pnpm build` writes. */
export const mainEntry = path.join(desktopDir, 'out/main/index.js');

/** The unpacked app electron-builder leaves next to the installer (see apps/desktop/test/packaged.e2e.ts). */
export function packagedExecutable(): string {
  const dist = path.join(desktopDir, 'dist');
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

/**
 * How the app shows its windows (test-hooks.ts): SUITE_TEST_WINDOWS, `hidden` by default. `SUITE_TEST_WINDOWS=shown
 * pnpm test:e2e` shows them, to watch a run.
 */
export function e2eWindowMode(value = process.env['SUITE_TEST_WINDOWS']): WindowMode {
  if (!value) return 'hidden';
  const mode = WINDOW_MODES.find((known) => known === value);
  if (!mode)
    throw new Error(`SUITE_TEST_WINDOWS must be ${WINDOW_MODES.join(', ')} or unset, not "${value}".`);
  return mode;
}

/**
 * The environment the app runs with. Tools built on Electron often export ELECTRON_RUN_AS_NODE=1, which would start
 * Electron as plain Node. A spec that tests import detection passes its own SUITE_IMPORT_HOME (launchWith's `env`).
 */
export function appEnv(dataDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key !== 'ELECTRON_RUN_AS_NODE') env[key] = value;
  }
  env['SUITE_DATA_DIR'] = dataDir;
  env['SUITE_TEST'] = '1';
  env['SUITE_TEST_WINDOWS'] = e2eWindowMode();
  // Hermetic import detection: never the developer's real home, where other apps' files can hang the core's threadpool.
  env['SUITE_IMPORT_HOME'] = path.join(dataDir, 'import-home');
  mkdirSync(env['SUITE_IMPORT_HOME'], { recursive: true });
  return env;
}

/**
 * Quits the app, and kills it if it hasn't exited after `graceMs`: a hung quit must not eat the test's time, nor
 * leave a core process behind.
 */
export async function closeApp(app: ElectronApplication, graceMs = 20_000): Promise<void> {
  let child: ReturnType<ElectronApplication['process']>;
  try {
    child = app.process();
  } catch {
    // Playwright drops an app soon after it exits (a test that quit it), and then process() throws: it's closed already.
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), graceMs);
  });
  const outcome = await Promise.race([app.close().then(() => 'closed' as const), timedOut]);
  clearTimeout(timer);
  if (outcome === 'timeout' && child.exitCode === null) child.kill('SIGKILL');
}

/** Starts the app; `recordVideoDir` records every window there (the fixture keeps the videos of failed tests). */
export function launchApp(
  dataDir: string,
  options: { recordVideoDir?: string } = {},
): Promise<ElectronApplication> {
  const env = appEnv(dataDir);
  const recordVideo = options.recordVideoDir ? { recordVideo: { dir: options.recordVideoDir } } : {};
  if (process.env['E2E_PACKAGED'] === '1')
    return electron.launch({ executablePath: packagedExecutable(), env, ...recordVideo });
  if (!existsSync(mainEntry)) throw new Error(`No built app at ${mainEntry}; run "pnpm build" first.`);
  return electron.launch({ args: [mainEntry], env, ...recordVideo });
}

/**
 * Launches the app for a test. A launch that fails (a crash at start-up, a core that won't boot) attaches the app's
 * logs before the error propagates, since the data directory holding them is removed right after.
 */
export async function launchForTest(
  dataDir: string,
  testInfo: TestInfo,
  launch: typeof launchApp = launchApp,
): Promise<ElectronApplication> {
  try {
    return await launch(dataDir, { recordVideoDir: videoDir(testInfo) });
  } catch (error) {
    await attachLogs(dataDir, testInfo);
    throw error;
  }
}

/** Resolves once the start screen has set its `welcome-interactive` mark (04 §6): Home, which the app opens on. */
export async function waitForStart(page: Page): Promise<void> {
  await page.waitForFunction(() => performance.getEntriesByName('welcome-interactive').length > 0);
}

/**
 * Resolves once the start screen is interactive, then leaves Home (home design H4) for the database applet with
 * ⌘⌥1 / Ctrl+Alt+1, where most specs start. A window opened for a connection doesn't start on Home.
 */
export async function waitForWelcome(page: Page): Promise<void> {
  await waitForStart(page);
  const home = page.getByTestId('shell.home');
  if ((await home.count()) === 0) return;
  await page.keyboard.press('ControlOrMeta+Alt+1');
  await home.waitFor({ state: 'detached' });
}

/** Reloads the window and waits for the welcome view again, so the UI reads what a test seeded. */
export async function reloadApp(page: Page): Promise<void> {
  await page.reload();
  await waitForWelcome(page);
}

type HookName = keyof MainTestHooks;
export type MainHook = <K extends HookName>(
  name: K,
  ...args: Parameters<MainTestHooks[K]>
) => Promise<Awaited<ReturnType<MainTestHooks[K]>>>;

/** Calls one of the main process's test hooks (`globalThis.suiteMainTest`, present only with SUITE_TEST=1). */
export function mainHookFor(app: ElectronApplication): MainHook {
  return (name, ...args) =>
    app.evaluate(
      async (_electron, [hook, hookArgs]) => {
        const hooks = (
          globalThis as unknown as { suiteMainTest?: Record<string, (...a: unknown[]) => unknown> }
        ).suiteMainTest;
        if (!hooks) throw new Error('The main process has no test hooks; launch with SUITE_TEST=1.');
        const fn = hooks[hook];
        if (!fn) throw new Error(`No main test hook "${hook}".`);
        return (await fn(...hookArgs)) as never;
      },
      [name, args] as [string, unknown[]],
    );
}

export const QUARANTINE_TAG = '@quarantine';

/**
 * Flake control (WP 2.9 item 6): a flaky test is tagged `@quarantine` with an `issue` annotation linking the tracking
 * issue. It is skipped unless E2E_QUARANTINE=1 (the nightly run sets it). Returns the skip reason, null for a test that
 * isn't quarantined, and throws for a quarantined test without an issue link.
 */
export function quarantineReason(
  tags: readonly string[],
  annotations: readonly { type: string; description?: string }[],
): string | null {
  if (!tags.includes(QUARANTINE_TAG)) return null;
  const issue = annotations.find((a) => a.type === 'issue' && /^https:\/\/\S+$/.test(a.description ?? ''));
  if (!issue?.description)
    throw new Error(
      `A ${QUARANTINE_TAG} test needs a tracking issue: { annotation: { type: 'issue', description: 'https://…' } }.`,
    );
  return `Quarantined, see ${issue.description} (run with E2E_QUARANTINE=1).`;
}

export interface AppOptions {
  /** What the test needs from the machine; it is skipped, with the reason, where any of it is unavailable. */
  requires: Requirement[];
  /** The `page` fixture stays on Home, the start screen, instead of going on to the database applet. */
  startOnHome: boolean;
}

export interface AppWorkerOptions {
  /** What this machine offers, probed once per worker. Self-tests override it. */
  available: Requirement[];
}

export interface AppFixtures {
  /** Skips the test before anything starts when `requires` isn't met. */
  requirementsMet: void;
  /** Enforces the quarantine rule (see `quarantineReason`). */
  quarantine: void;
  /** This test's SUITE_DATA_DIR, removed after the test. */
  dataDir: string;
  app: ElectronApplication;
  /** The first window, with the welcome view interactive (or Home, with `startOnHome`). */
  page: Page;
  /** A typed core client over a window port of `page`, for seeding and assertions. */
  core: CoreClient;
  /** Picks paths in main's dialogs from `page`, as the user does, so the core may use them (dialogs.ts). */
  pick: PickPaths;
  mainHook: MainHook;
  /** Per-test databases on the server engines, dropped after the test. */
  databases: TestDatabases;
}

export const test = base.extend<AppOptions & AppFixtures, AppWorkerOptions>({
  requires: [[], { option: true }],
  startOnHome: [false, { option: true }],
  available: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
    async ({}, use) => {
      await use(await detectAvailable());
    },
    { option: true, scope: 'worker' },
  ],
  requirementsMet: [
    async ({ requires, available }, use, testInfo) => {
      const offered = new Set(available);
      const broken = enforcedRequirements(requires, offered, requiredFromEnv());
      if (broken) throw new Error(broken);
      const reason = unmetRequirements(requires, offered);
      testInfo.skip(reason !== null, reason ?? '');
      await use();
    },
    { auto: true },
  ],
  quarantine: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
    async ({}, use, testInfo) => {
      const reason = quarantineReason(testInfo.tags, testInfo.annotations);
      testInfo.skip(reason !== null && process.env['E2E_QUARANTINE'] !== '1', reason ?? '');
      await use();
    },
    { auto: true },
  ],
  dataDir: async ({ requirementsMet, quarantine }, use) => {
    void requirementsMet;
    void quarantine;
    const dataDir = freshDataDir();
    try {
      await use(dataDir);
    } finally {
      removeDataDir(dataDir);
    }
  },
  app: async ({ dataDir }, use, testInfo) => {
    const app = await launchForTest(dataDir, testInfo);
    try {
      await startTrace(app);
      await use(app);
    } finally {
      await collectFromRunningApp(app, testInfo);
      await closeApp(app);
      await collectAfterClose(dataDir, testInfo);
    }
  },
  page: async ({ app, startOnHome }, use) => {
    const page = await app.firstWindow();
    if (startOnHome) await waitForStart(page);
    else await waitForWelcome(page);
    await use(page);
  },
  core: async ({ page }, use) => {
    const core = reconnectingCoreClient(page);
    try {
      await core.ready;
      await use(core);
    } finally {
      core.close();
    }
  },
  pick: async ({ app, page }, use) => {
    await use(pathPicker(app, page));
  },
  databases: async ({ core }, use) => {
    const databases = testDatabases(core);
    try {
      await use(databases);
    } finally {
      await databases.dropAll();
    }
  },
  mainHook: async ({ app }, use) => {
    await use(mainHookFor(app));
  },
});

export { expect } from '@playwright/test';
