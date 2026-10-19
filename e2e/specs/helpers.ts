import { mkdirSync, realpathSync } from 'node:fs';

import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { ConnectionConfig, PreloadApi } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import {
  appEnv,
  closeApp,
  mainEntry,
  mainHookFor,
  packagedExecutable,
  reloadApp,
  waitForStart,
  waitForWelcome,
  test,
} from '../fixtures/app';
import { type Editor, pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture } from '../seed/fixtures';

// Shared steps of the requirement specs (WP 3.2). Page objects stay the only place that finds elements; these
// helpers only chain their methods and the harness's seeding.

/**
 * Answers the next native file dialogs in the main process: Electron's own dialogs can't be driven, so the test
 * replaces them. `save` is the path a save dialog returns, `open` the files an open dialog returns, `directory` the
 * folder; null cancels.
 */
export async function stubFileDialogs(
  app: ElectronApplication,
  answers: { save?: string | null; open?: string[] | null; directory?: string | null },
): Promise<void> {
  await app.evaluate(({ dialog }, stub) => {
    if (stub.save !== undefined)
      dialog.showSaveDialog = () =>
        Promise.resolve({ canceled: stub.save === null, filePath: stub.save ?? '' });
    if (stub.open !== undefined || stub.directory !== undefined)
      dialog.showOpenDialog = (...args: unknown[]) => {
        const options = args.at(-1) as { properties?: string[] };
        const paths = options.properties?.includes('openDirectory')
          ? stub.directory === null || stub.directory === undefined
            ? []
            : [stub.directory]
          : (stub.open ?? []);
        return Promise.resolve({ canceled: paths.length === 0, filePaths: paths });
      };
  }, answers);
}

/**
 * A folder for the files a test picks in a file dialog: the test's own output folder. The core refuses the app's own
 * folders even for a file the user chose, and the test's `dataDir` is the app's data folder, as is any <tmp>/suite-*
 * folder to the core (ROB-89, ROB-99).
 */
export function userFolder(): string {
  const folder = test.info().outputPath('user-files');
  mkdirSync(folder, { recursive: true });
  return realpathSync(folder);
}

/**
 * Picks `files` in main's open dialog with `grant`, as the transfer and import dialogs do, so the core may read them
 * (ROB-99): for a test that calls those methods through `core` instead of the dialogs.
 */
export async function chooseFiles(app: ElectronApplication, page: Page, files: string[]): Promise<void> {
  await stubFileDialogs(app, { open: files });
  await page.evaluate(() =>
    (window as unknown as { suite: PreloadApi }).suite.dialogs.openFile({ grant: true, multiple: true }),
  );
}

/** What a native message box showed, as `stubMessageBoxes` records it. */
export interface RecordedMessageBox {
  type?: string;
  title?: string;
  message: string;
  detail?: string;
  buttons?: string[];
}

/**
 * Answers every native message box in the main process with the button at `response` (0 is the first), like
 * `stubFileDialogs`, and records what each box showed; `recordedMessageBoxes` reads them back.
 */
export async function stubMessageBoxes(
  app: ElectronApplication,
  answer: { response: number },
): Promise<void> {
  await app.evaluate(({ dialog }, stub) => {
    const recorded: RecordedMessageBox[] = [];
    (globalThis as { __e2eMessageBoxes?: RecordedMessageBox[] }).__e2eMessageBoxes = recorded;
    // Called as (options) or (window, options). The options' AbortSignal isn't recorded: it can't leave the process.
    dialog.showMessageBox = (...args: unknown[]) => {
      const { type, title, message, detail, buttons } = args.at(-1) as RecordedMessageBox;
      recorded.push({ type, title, message, detail, buttons });
      return Promise.resolve({ response: stub.response, checkboxChecked: false });
    };
  }, answer);
}

/** The message boxes shown since `stubMessageBoxes`, oldest first. */
export function recordedMessageBoxes(app: ElectronApplication): Promise<RecordedMessageBox[]> {
  return app.evaluate(() => [
    ...((globalThis as { __e2eMessageBoxes?: RecordedMessageBox[] }).__e2eMessageBoxes ?? []),
  ]);
}

/** Starts another instance of the app with extra command-line arguments or environment. Close it with closeApp. */
export async function launchWith(
  dataDir: string,
  options: { args?: string[]; env?: Record<string, string>; welcome?: boolean } = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...appEnv(dataDir), ...options.env };
  const args = options.args ?? [];
  const app =
    process.env['E2E_PACKAGED'] === '1'
      ? await electron.launch({ executablePath: packagedExecutable(), args, env })
      : await electron.launch({ args: [mainEntry, ...args], env });
  const page = await app.firstWindow();
  // A relaunch restores the last workspace behind Home, which may not be the welcome view; `welcome: false` stays on
  // Home (the start screen) for the test to go on from.
  if (options.welcome ?? true) await waitForWelcome(page);
  else await waitForStart(page);
  return { app, page };
}

/** Opens a new window (the test hook does what "New window" does) and waits for its welcome view. */
export async function openNewWindow(app: ElectronApplication): Promise<Page> {
  const opened = app.waitForEvent('window');
  await mainHookFor(app)('newWindow', {});
  const page = await opened;
  await waitForWelcome(page);
  return page;
}

export { closeApp };

/** Seeds a SQLite connection with the fixture tables, reloads the UI and opens it in this window. */
export async function openSqlite(
  page: Page,
  core: CoreClient,
  dataDir: string,
  name = 'shop',
): Promise<ConnectionConfig> {
  const connection = await sqliteConnection(core, dataDir, { name });
  await loadFixture(core, connection.id, 'sqlite');
  await reloadApp(page);
  await openSaved(page, name);
  return connection;
}

/** Opens a connection the UI already lists and waits for its explorer. */
export async function openSaved(page: Page, name: string): Promise<void> {
  const { welcome, explorer } = pagesFor(page);
  await welcome.connect(name);
  await explorer.expectConnected(name);
}

/** Opens a new query tab and returns its editor. */
export async function newQuery(page: Page): Promise<Editor> {
  const { shell } = pagesFor(page);
  await shell.runCommand('New query', 'query.newTab');
  const editor = shell.queryEditor();
  await editor.content.waitFor();
  return editor;
}

/**
 * Records what the window copies instead of writing the OS clipboard, which parallel workers share. Returns a reader
 * of everything copied so far.
 */
export async function recordClipboard(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const copied: string[] = [];
    (window as unknown as { __e2eCopied: string[] }).__e2eCopied = copied;
    navigator.clipboard.writeText = (text: string) => {
      copied.push(text);
      return Promise.resolve();
    };
    navigator.clipboard.readText = () => Promise.resolve(copied.at(-1) ?? '');
  });
  return () => page.evaluate(() => [...(window as unknown as { __e2eCopied: string[] }).__e2eCopied]);
}
