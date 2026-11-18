/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { test as base, expect, type Locator, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';
import { createServer, type ViteDevServer } from 'vite';

// Browser flow helpers for feature WPs (WP 0.4 item 20): the app in mock mode, the palette, the active tab.

export interface MockApp {
  url: string;
  close(): Promise<void>;
}

/**
 * Playwright's `test` with `mockApp`, the app's dev server in mock mode: one per worker, shared by every spec file the
 * worker runs, so a worker transforms the app once. Read it in beforeAll: `test.beforeAll(({ mockApp }) => …)`.
 */
export const test = base.extend<object, { mockApp: MockApp }>({
  mockApp: [
    // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
    async ({}, use, workerInfo) => {
      const app = await startMockApp(workerInfo.parallelIndex);
      await use(app);
      await app.close();
    },
    { scope: 'worker' },
  ],
});

/**
 * Starts the app's dev server on a free port (spec 04 §2.4), with a dependency cache of its own for the worker at
 * `parallelIndex`: Vite's optimiser has no lock, so servers sharing a cache rename its files away under each other.
 */
async function startMockApp(parallelIndex: number): Promise<MockApp> {
  const server: ViteDevServer = await createServer({
    configFile: fileURLToPath(new URL('../../../vite.config.ts', import.meta.url)),
    root: fileURLToPath(new URL('../../..', import.meta.url)),
    cacheDir: fileURLToPath(
      new URL(`../../../node_modules/.vite-browser-test/${parallelIndex}`, import.meta.url),
    ),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The app dev server did not report a URL.');
  return { url, close: () => server.close() };
}

/**
 * Opens the app with a scenario and a clean mock (localStorage cleared), and waits for the shell. The app opens on Home
 * (home design H4); unless `home` is set, this goes on to the database applet with ⌘⌥1, where most specs start. Records
 * console errors into `errors`. `settings` start in the mock's persisted settings, which fill the rest with defaults.
 */
export async function openApp(
  page: Page,
  app: MockApp,
  options: { scenario?: string; errors?: string[]; settings?: Partial<Settings>; home?: boolean } = {},
): Promise<void> {
  if (options.errors) {
    const errors = options.errors;
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));
  }
  // The sites scenario's crash-looping process raises an error notification, and an error toast stays until it is
  // closed (UI-14): close it whenever it shows. The click goes straight to its close button, which a modal dialog's
  // overlay would otherwise catch, and leaves the focus where the test put it. A closed toast counts as gone: a test's
  // fake clock may keep it on the page. The toast is its title alone ("api’s web server stopped"); its body is in
  // Notifications (UI-14).
  await page.addLocatorHandler(
    page.locator('[data-sonner-toast]:not([data-removed="true"])', { hasText: /’s .+ stopped/ }),
    (toast) => toast.getByRole('button', { name: 'Close toast' }).dispatchEvent('click'),
  );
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
  if (!options.home) await leaveHome(page);
}

/** Leaves Home, which the app opens on, for the first applet (⌘⌥1 / Ctrl+Alt+1); call it after a reload. */
export async function leaveHome(page: Page): Promise<void> {
  await expect(page.getByTestId('shell.home')).toBeVisible();
  // The app picks Mod from the user agent, which a test may spoof (the Vim test poses as Linux), while
  // `ControlOrMeta` follows the host Playwright runs on.
  const mac = await page.evaluate(() => /Mac/.test(navigator.userAgent));
  await page.keyboard.press(mac ? 'Meta+Alt+1' : 'Control+Alt+1');
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
}

/** How many lines an element's text takes: its line boxes, by their distinct tops. */
export const lineCount = (locator: Locator): Promise<number> =>
  locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
  });

/** Opens the command palette with its shortcut. */
export async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByTestId('shell.palette.input')).toBeFocused();
}

/** Runs a command through the palette by typing its title. */
export async function runFromPalette(page: Page, query: string): Promise<void> {
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill(query);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('shell.palette')).toBeHidden();
}

/** The colour a CSS colour expression computes to in the page, e.g. var(--env-production) → 'rgb(255, 90, 106)'. */
export function cssColor(page: Page, css: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement('div');
    probe.style.color = value;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, css);
}

/** The active tab's title, or null without one. */
export async function activeTabTitle(page: Page): Promise<string | null> {
  const tab = page.locator('[role="tab"][aria-selected="true"]');
  return (await tab.count()) === 0 ? null : tab.innerText();
}

/**
 * Walks an open palette's list with the arrow keys: down past its visible height, back up to the first option (its
 * group label shown too), up again (wraps to the last) and down (wraps to the first). After every walk the highlight
 * is where the keys put it and inside the list. (Headless Chromium fires no mousemove under a still pointer when the
 * list scrolls, so the pointer guard is covered by the composable's unit test, not here.)
 */
export async function expectArrowKeysKeepHighlightInView(page: Page, list: Locator): Promise<void> {
  const options = list.getByRole('option');
  const count = await options.count();
  const fits = await list.evaluate(
    (el) =>
      [...el.querySelectorAll('[role="option"]')].filter(
        (option) => option.getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom,
      ).length,
  );
  const deep = fits + 2;
  expect(count, 'enough options to scroll').toBeGreaterThan(deep);

  const press = async (key: 'ArrowDown' | 'ArrowUp', times: number): Promise<void> => {
    for (let i = 0; i < times; i++) await page.keyboard.press(key);
  };
  const highlighted = async (index: number, label?: Locator): Promise<void> => {
    await expect(options.nth(index)).toHaveAttribute('aria-selected', 'true');
    await expectInside(options.nth(index), list);
    if (label) await expectInside(label, list);
  };
  // The first group's first child: its label, or its first option when it has none.
  const firstLabel = list.getByRole('group').first().locator(':scope > *').first();

  await press('ArrowDown', deep);
  await highlighted(deep);
  await press('ArrowUp', deep);
  await highlighted(0, firstLabel);
  await press('ArrowUp', 1);
  await highlighted(count - 1);
  await press('ArrowDown', 1);
  await highlighted(0, firstLabel);
}

/** Fails unless `element` lies wholly inside `container`'s box. */
async function expectInside(element: Locator, container: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const [outer, inner] = await Promise.all([container.boundingBox(), element.boundingBox()]);
      if (!outer || !inner) return 'not rendered';
      // Half a pixel for subpixel layout: an option scrolled to the nearest edge sits exactly on it.
      return inner.y >= outer.y - 0.5 && inner.y + inner.height <= outer.y + outer.height + 0.5
        ? 'inside'
        : `${inner.y}..${inner.y + inner.height} is outside ${outer.y}..${outer.y + outer.height}`;
    })
    .toBe('inside');
}

/**
 * The Settings index entry that shows a section: its own page, or the applet's page that holds it (UI design pass §2),
 * whose entry lists its sections in `data-sections`.
 */
export function settingsEntry(page: Page, section: string): Locator {
  return page
    .locator(
      `[data-testid="settings.sections.${section}"], [data-testid^="settings.sections."][data-sections~="${section}"]`,
    )
    .first();
}

/**
 * Makes `projectId` the window's Project (null: No project) through the sidebar's Project switcher. A Project is a
 * workspace (UI design pass principle 9, UI-19): an applet lists only the window's Project's things, so a spec chooses
 * the Project a site, scratchpad or Server belongs to before it opens it.
 */
export async function chooseProject(page: Page, projectId: string | null): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page
    .getByTestId(projectId === null ? 'projects.picker.none' : `projects.picker.project.${projectId}`)
    .click();
  await expect(page.getByTestId('projects.picker.menu')).toBeHidden();
}
