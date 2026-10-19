import { expect, type Page } from '@playwright/test';

import {
  cssColor,
  expectArrowKeysKeepHighlightInView,
  leaveHome,
  type MockApp,
  openApp,
  openPalette,
  runFromPalette,
  test,
} from './_harness';
import { openConnection, openSqlite, openTable, PROD_EU } from './a11y/screens';

// WP 0.4 acceptance criterion 11: mock mode loads, the palette opens and runs a command, and the theme switches.
// Light and dark screenshots go to test-results/, which CI uploads.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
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
  await leaveHome(page);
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
  // The breadcrumb takes the pointer, so its tooltip opens in the macOS app too; the space around it still drags.
  expect(
    await page
      .getByTestId('shell.titlebar.breadcrumb')
      .locator('ol')
      .evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region')),
  ).toBe('no-drag');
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

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`the rail and its mark, the Home tile (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    const settings = { 'appearance.theme': kind, [pick]: theme } as const;
    // One applet: the rail still shows, with the mark at its top (maintainer, 2026-10-15), which is Home's tile.
    await openApp(page, app, { settings, home: true });
    const home = page.getByTestId('shell.rail.home');
    await expect(home.getByTestId('shell.rail.mark')).toBeVisible();
    await expect(home).toHaveAttribute('aria-current', 'page');
    await expect(home).toHaveAccessibleName('Home');
    await expect(page.getByTestId('shell.switcher.database')).not.toHaveAttribute('aria-current', 'page');
    await page.screenshot({
      path: testInfo.outputPath(`rail-${theme}-home-zoom.png`),
      clip: { x: 0, y: 0, width: 360, height: 220 },
    });
    await page.getByTestId('shell.switcher.database').click();
    await expect(page.getByTestId('shell.switcher.database')).toHaveAttribute('aria-current', 'page');
    await expect(home).not.toHaveAttribute('aria-current', 'page');
    await page.screenshot({ path: testInfo.outputPath(`rail-${theme}.png`) });
    await page.screenshot({
      path: testInfo.outputPath(`rail-${theme}-zoom.png`),
      clip: { x: 0, y: 0, width: 360, height: 220 },
    });
    await home.click();
    await expect(page.getByTestId('shell.home')).toBeVisible();
  });
}

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`the status bar sits under the applet, so the rail never moves (${theme})`, async ({
    page,
  }, testInfo) => {
    const [width, height] = [1280, 800];
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openApp(page, app, { settings: { 'appearance.theme': kind, [pick]: theme } });
    await openSqlite(page);
    const bar = page.getByTestId('shell.statusbar');
    const gear = page.getByTestId('shell.switcher.settings');
    await expect(bar).toBeVisible();
    await page.mouse.move(width / 2, height / 2);
    const corner = async (name: string): Promise<void> => {
      await page.screenshot({
        path: testInfo.outputPath(`statusbar-${theme}-${name}.png`),
        clip: { x: 0, y: height - 160, width: 420, height: 160 },
      });
    };
    await page.screenshot({ path: testInfo.outputPath(`statusbar-${theme}-database.png`) });
    await corner('corner');
    // The inset panel beside the rail, with the sidebar hidden.
    await page.keyboard.press('ControlOrMeta+B');
    await expect(page.getByTestId('shell.sidebar')).toHaveCount(0);
    await corner('corner-no-sidebar');
    await page.keyboard.press('ControlOrMeta+B');
    await expect(page.getByTestId('shell.sidebar')).toBeVisible();

    // The rail runs to the window's bottom; the bar from the rail's right edge to the window's.
    const rail = await page.getByTestId('shell.switcher').boundingBox();
    expect(rail && rail.y + rail.height).toBe(height);
    const right = rail ? rail.x + rail.width : NaN;
    const box = await bar.boundingBox();
    expect(box).toEqual({ x: right, y: height - 30, width: width - right, height: 30 });

    // Switching applets, or closing the connection, takes the bar away and moves nothing on the rail.
    const settled = await gear.boundingBox();
    expect(settled).not.toBeNull();
    await page.getByTestId('shell.switcher.code').click();
    await expect(page.getByTestId('shell.switcher.code')).toHaveAttribute('aria-current', 'page');
    await expect(bar).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(`statusbar-${theme}-code.png`) });
    expect(await gear.boundingBox()).toEqual(settled);
    await page.getByTestId('shell.switcher.database').click();
    await expect(bar).toBeVisible();
    expect(await gear.boundingBox()).toEqual(settled);

    // Behind Home it stays laid out but hidden and inert, and Home covers it, so leaving Home shifts nothing.
    await page.getByTestId('shell.rail.home').click();
    await expect(page.getByTestId('shell.home')).toBeVisible();
    await expect(bar).toBeHidden();
    await expect(bar).toHaveAttribute('inert');
    expect(await bar.boundingBox()).toEqual(box);
    expect(await gear.boundingBox()).toEqual(settled);
    const home = await page.getByTestId('shell.home').boundingBox();
    expect(home && home.y + home.height).toBe(height);
    await corner('corner-home');
    await page.getByTestId('shell.switcher.database').click();
    await expect(bar).toBeVisible();
    await expect(bar).not.toHaveAttribute('inert');
    expect(await bar.boundingBox()).toEqual(box);

    await runFromPalette(page, 'close connection');
    await expect(page.getByTestId('shell.welcome')).toBeVisible();
    await expect(bar).toHaveCount(0);
    expect(await gear.boundingBox()).toEqual(settled);
    await corner('corner-welcome');
  });
}

/** Drags a resize handle by (dx, dy). */
async function drag(page: Page, testId: string, dx: number, dy: number): Promise<void> {
  const box = await page.getByTestId(testId).boundingBox();
  if (!box) throw new Error(`${testId} is not on screen`);
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  await page.mouse.up();
}

const size = async (page: Page, testId: string): Promise<{ width: number; height: number }> => {
  const box = await page.getByTestId(testId).boundingBox();
  return { width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0) };
};

test('the inset panel: the sidebar, right and bottom panels resize and keep their sizes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  await openSqlite(page);
  // Tabs and panels sit on the inset panel; the sidebar on the frame.
  const inset = page.getByTestId('shell.inset');
  await expect(inset.getByTestId('shell.tabs')).toBeVisible();
  await expect(inset.getByTestId('shell.sidebar')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+J');
  await expect(inset.getByTestId('shell.panel.bottom')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+B');
  // The right panel continues the same inset surface beside it.
  await expect(page.getByTestId('shell.inset.right').getByTestId('shell.panel.right')).toBeVisible();

  const before = {
    sidebar: await size(page, 'shell.sidebar'),
    right: await size(page, 'shell.panel.right'),
    bottom: await size(page, 'shell.panel.bottom'),
  };
  await drag(page, 'shell.sidebar.handle', 80, 0);
  await drag(page, 'shell.panel.right.handle', -60, 0);
  await drag(page, 'shell.panel.bottom.handle', 0, -50);
  await expect
    .poll(async () => (await size(page, 'shell.sidebar')).width)
    .toBeGreaterThan(before.sidebar.width + 60);
  await expect
    .poll(async () => (await size(page, 'shell.panel.right')).width)
    .toBeGreaterThan(before.right.width + 40);
  await expect
    .poll(async () => (await size(page, 'shell.panel.bottom')).height)
    .toBeGreaterThan(before.bottom.height + 30);
  const after = {
    sidebar: (await size(page, 'shell.sidebar')).width,
    right: (await size(page, 'shell.panel.right')).width,
    bottom: (await size(page, 'shell.panel.bottom')).height,
  };

  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  if ((await page.getByTestId('shell.sidebar').count()) === 0) await openSqlite(page);
  await expect.poll(async () => (await size(page, 'shell.sidebar')).width).toBe(after.sidebar);
  await expect.poll(async () => (await size(page, 'shell.panel.right')).width).toBe(after.right);
  await expect.poll(async () => (await size(page, 'shell.panel.bottom')).height).toBe(after.bottom);
});

test("the active tab's underline is 2 px and the tab strip doesn't scroll", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  await openSqlite(page);
  await openTable(page, 'customers');
  const underline = page.locator('[role="tab"][aria-selected="true"] [data-testid="shell.tab.underline"]');
  expect((await underline.boundingBox())?.height).toBe(2);
  const tablist = page.getByTestId('shell.tabs').getByRole('tablist');
  expect(await tablist.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
  // The underline is drawn whole, on the strip's bottom line.
  const [line, strip] = [await underline.boundingBox(), await page.getByTestId('shell.tabs').boundingBox()];
  expect(line && strip && Math.round(line.y + line.height)).toBe(strip && Math.round(strip.y + strip.height));
});
