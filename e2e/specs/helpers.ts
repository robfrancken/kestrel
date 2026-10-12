import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { appEnv, closeApp, mainEntry, packagedExecutable, reloadApp, waitForWelcome } from '../fixtures/app';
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

/** Starts another instance of the app with extra command-line arguments or environment. Close it with closeApp. */
export async function launchWith(
  dataDir: string,
  options: { args?: string[]; env?: Record<string, string> } = {},
): Promise<{ app: ElectronApplication; page: Page }> {
  const env = { ...appEnv(dataDir), ...options.env };
  const args = options.args ?? [];
  const app =
    process.env['E2E_PACKAGED'] === '1'
      ? await electron.launch({ executablePath: packagedExecutable(), args, env })
      : await electron.launch({ args: [mainEntry, ...args], env });
  const page = await app.firstWindow();
  await waitForWelcome(page);
  return { app, page };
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
