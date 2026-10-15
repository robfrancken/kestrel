import { expect, test, type Page } from '@playwright/test';

import {
  cssColor,
  expectArrowKeysKeepHighlightInView,
  openApp,
  openPalette,
  runFromPalette,
  startMockApp,
  type MockApp,
} from './_harness';
import { openConnection, openSqlite, openTable, PROD_EU } from './a11y/screens';

// WP 0.4 acceptance criterion 11: mock mode loads, the palette opens and runs a command, and the theme switches.
// Light and dark screenshots go to test-results/, which CI uploads.

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

test('loads mock mode, runs commands from the palette, and switches theme', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.getByTestId('shell.welcome')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('shell-light.png') });

  await openPalette(page);
  await expect(page.getByTestId('shell.palette.item.app.toggleTheme')).toBeVisible();
  await page.keyboard.press('Escape');

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('shell-dark.png') });

  // The setting persists through the mock's localStorage.
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  expect(errors).toEqual([]);
});

test('keeps the highlighted command in view while the arrow keys move it, wrapping both ways', async ({
  page,
}) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openPalette(page);
  const list = page.getByTestId('shell.palette.list');
  await expect(list.getByRole('option').first()).toBeVisible();
  await expectArrowKeysKeepHighlightInView(page, list);
  expect(errors).toEqual([]);
});

test('renders the ui-kit gallery at #/dev/ui', async ({ page }) => {
  await page.goto(`${app.url}#/dev/ui`);
  await expect(page.getByTestId('dev.gallery')).toBeVisible();
  await expect(page.getByTestId('gallery.ready')).toBeVisible();
});

// Design language D3: the title bar, the environment cues, the inset panel and the palette, in a browser. Screenshots
// for each Graphite theme and shape go to test-results/.

const LONG = 'a-project-with-a-really-quite-remarkably-long-name-for-a-narrow-window';

test('title bar at 640 px: one 44 px row, the breadcrumb truncates, the search field becomes an icon', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 640, height: 600 });
  await openApp(page, app, { scenario: 'projects', settings: { 'labs.projects': true } });
  // A Project with a long name and a long environment name, opened from a folder (the mock accepts temp folders).
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId('projects.picker.openFolder').click();
  await page.getByTestId('shell.dialog.input').fill(`/tmp/${LONG}`);
  await page.getByTestId('shell.dialog.confirm').click();
  await page.getByTestId('projects.openFolder.name').fill(LONG);
  await page.getByTestId('projects.environments.name.local').fill('Production with a long environment name');
  await page.getByTestId('projects.environments.tag.local').selectOption('production');
  await page.getByTestId('projects.openFolder.create').click();
  await expect(page.getByTestId('projects.openFolder')).toBeHidden();
  await openSqlite(page);
  // A query tab with a long title.
  await runFromPalette(page, 'New query tab');
  await runFromPalette(page, 'Rename query tab');
  await page.getByTestId('shell.dialog.input').fill('monthly revenue by region and channel, last quarter');
  await page.getByTestId('shell.dialog.confirm').click();

  const bar = page.getByTestId('shell.titlebar');
  expect((await bar.boundingBox())?.height).toBe(44);
  for (const id of [
    'projects.picker.trigger',
    'projects.environment.trigger',
    'shell.titlebar.breadcrumb',
    'shell.titlebar.search',
  ]) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box && box.y >= 0 && box.y + box.height <= 44, `${id} on the one row`).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(640);

  // The breadcrumb truncates, and its tooltip shows the whole path.
  const crumbs = page.getByTestId('shell.titlebar.breadcrumb');
  expect(
    await crumbs.evaluate((el) =>
      [...el.querySelectorAll('.truncate')].some((span) => span.scrollWidth > span.clientWidth),
    ),
  ).toBe(true);
  await crumbs.hover();
  await expect(page.getByText(/local\.sqlite \/ monthly revenue by region/).first()).toBeVisible();

  // The search field is an icon button with the same accessible name, and still opens the palette.
  const search = page.getByTestId('shell.titlebar.search');
  expect((await search.boundingBox())?.width).toBeLessThanOrEqual(30);
  await expect(search).toHaveAccessibleName('Search or run a command');
  await page.screenshot({ path: testInfo.outputPath('titlebar-640.png') });
  await search.click();
  await expect(page.getByTestId('shell.palette.input')).toBeFocused();
});

test('title bar at 1280 px: the search field shows its text and the palette shortcut', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  const search = page.getByTestId('shell.titlebar.search');
  await expect(search).toContainText('Search or run a command');
  await expect(search.getByTestId('shared.shortcut.app.commandPalette')).toHaveText(/^(⌘K|Ctrl\+K)$/);
  // The title bar is the one drag region (its children inherit it); its controls aren't.
  const drags = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[style*="app-region: drag"]')].map(
      (el) => el.dataset['testid'] ?? el.tagName,
    ),
  );
  expect(drags).toEqual(['shell.titlebar']);
  expect(await search.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe(
    'no-drag',
  );
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`environment cues and the palette (${theme}, ${shape})`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      await openApp(page, app, {
        settings: { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape },
      });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      // Production: the red hairline, the wash behind the title bar and the production pill.
      await openConnection(page, 'prod-eu', PROD_EU);
      const hairline = page.getByTestId('shell.envCue.hairline');
      const red = await cssColor(page, 'var(--env-production)');
      await expect.poll(() => hairline.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(red);
      expect(await hairline.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
      const bar = page.getByTestId('shell.titlebar');
      expect(await bar.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('radial-gradient');
      await expect(page.getByTestId('shared.environmentBadge.production').first()).toBeVisible();
      await expect(page.getByTestId('shell.inset')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`production-${theme}-${shape}.png`) });

      // The palette names the window's environment; the highlighted command is flat.
      await openPalette(page);
      await expect(page.getByTestId('shell.palette.scope')).toContainText('prod-eu · Production');
      const selected = page.locator(
        '[data-testid="shell.palette.list"] [role="option"][aria-selected="true"]',
      );
      expect(await selected.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
      await expect(page.getByTestId('shell.palette.hint.run')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`palette-${theme}-${shape}.png`) });
      await page.keyboard.press('Escape');

      // A local connection: no hairline, no wash, the neutral pill.
      await openSqlite(page);
      await expect(hairline).toHaveCount(0);
      expect(await bar.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none');
      await expect(page.getByTestId('shared.environmentBadge.local').first()).toBeVisible();
      await openTable(page, 'customers');
      await page.screenshot({ path: testInfo.outputPath(`local-${theme}-${shape}.png`) });
    });
  }
}

test('the inset panel: the sidebar resizes from its edge and keeps its width', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  await openSqlite(page);
  const sidebar = page.getByTestId('shell.sidebar');
  const before = (await sidebar.boundingBox())?.width ?? 0;
  const handle = (await page.getByTestId('shell.sidebar.handle').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + 80, handle.y + handle.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeGreaterThan(before + 60);
  const after = (await sidebar.boundingBox())?.width ?? 0;
  // Tabs and panels sit on the inset panel; the sidebar on the frame.
  const inset = page.getByTestId('shell.inset');
  await expect(inset.getByTestId('shell.tabs')).toBeVisible();
  await expect(inset.getByTestId('shell.sidebar')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+J');
  await expect(inset.getByTestId('shell.panel.bottom')).toBeVisible();

  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  if ((await sidebar.count()) === 0) await openSqlite(page);
  await expect
    .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
    .toBe(Math.round(after));
});
