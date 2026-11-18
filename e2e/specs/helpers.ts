import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';

import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import type { ConnectionConfig, PromptRequest } from '@suite/contracts';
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
} from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { type Editor, pagesFor } from '../pages';
import { sqliteConnection } from '../seed/connections';
import { loadFixture } from '../seed/fixtures';

// Shared steps of the requirement specs (WP 3.2). Page objects stay the only place that finds elements; these
// helpers only chain their methods and the harness's seeding.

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
export { pathPicker, stubFileDialogs, userFolder } from '../fixtures/dialogs';

/** Seeds a SQLite connection with the fixture tables, reloads the UI and opens it in this window. */
export async function openSqlite(
  page: Page,
  core: CoreClient,
  pick: PickPaths,
  name = 'shop',
): Promise<ConnectionConfig> {
  const connection = await sqliteConnection(core, pick, { name });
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

/**
 * Confirms what the approval ladder asks this client, as a person would: a destructive step (removing a branch site)
 * asks to confirm even on Local. Returns the unsubscribe.
 */
export function confirmPrompts(core: CoreClient): () => void {
  return core.on('prompt.request', (request: PromptRequest) => {
    if (request.kind === 'confirm')
      void core.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'confirm', confirmed: true, typedText: request.typed?.expected ?? '' },
      });
  });
}

/** GETs a URL; `host` sends that Host header (the router maps it to a site), with the request to 127.0.0.1. */
export function httpGet(url: string, host?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: host === undefined ? {} : { host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Points this test's app at a free port for the site router, before it starts a site. The default, 8180, is the
 * developer's own: an app left running on this machine (`pnpm dev`) holds it, and the test's router then can't listen.
 */
export async function ownRouterPort(core: CoreClient): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await core.settings.set({ key: 'sites.routerPort', value: port });
  return port;
}
