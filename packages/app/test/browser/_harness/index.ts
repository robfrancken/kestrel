/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';
import { createServer, type ViteDevServer } from 'vite';

// Browser flow helpers for feature WPs (WP 0.4 item 20): the app in mock mode, the palette, the active tab.

export interface MockApp {
  url: string;
  close(): Promise<void>;
}

/** Starts the app's dev server on a free port (spec 04 §2.4). Call once per file, in beforeAll. */
export async function startMockApp(): Promise<MockApp> {
  const server: ViteDevServer = await createServer({
    configFile: fileURLToPath(new URL('../../../vite.config.ts', import.meta.url)),
    root: fileURLToPath(new URL('../../..', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The app dev server did not report a URL.');
  return { url, close: () => server.close() };
}

/**
 * Opens the app with a scenario and a clean mock (localStorage cleared), and waits for the shell. Records console
 * errors into `errors`. `settings` start in the mock's persisted settings, which fill the rest with defaults.
 */
export async function openApp(
  page: Page,
  app: MockApp,
  options: { scenario?: string; errors?: string[]; settings?: Partial<Settings> } = {},
): Promise<void> {
  if (options.errors) {
    const errors = options.errors;
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
  }
  const scenario = options.scenario ?? 'default';
  await page.goto(`${app.url}?scenario=${scenario}`);
  await page.evaluate(
    ({ key, settings }) => {
      localStorage.clear();
      if (settings) localStorage.setItem(key, JSON.stringify(settings));
    },
    { key: `suite.mock.v1.${scenario}.settings`, settings: options.settings ?? null },
  );
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
}

/** Opens the command palette with its shortcut. */
export async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await expect(page.getByTestId('shell.palette.input')).toBeFocused();
}

/** Runs a command through the palette by typing its title. */
export async function runFromPalette(page: Page, query: string): Promise<void> {
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill(query);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('shell.palette')).toBeHidden();
}

/** The active tab's title, or null without one. */
export async function activeTabTitle(page: Page): Promise<string | null> {
  const tab = page.locator('[role="tab"][aria-selected="true"]');
  return (await tab.count()) === 0 ? null : tab.innerText();
}
