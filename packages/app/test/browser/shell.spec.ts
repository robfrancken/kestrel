import { expect, type Page } from '@playwright/test';

import {
  expectArrowKeysKeepHighlightInView,
  leaveHome,
  type MockApp,
  openApp,
  openPalette,
  runFromPalette,
  test,
} from './_harness';
import { openSqlite, openTable } from './a11y/screens';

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

test('title bar at 640 px: one 44 px row, the breadcrumb truncates, the sidebar is icons', async ({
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
  await page.getByTestId('projects.environments.tag.local.production').click();
  await page.getByTestId('projects.openFolder.create').click();
  await expect(page.getByTestId('projects.openFolder')).toBeHidden();
  await openSqlite(page);
  // A query tab with a long title.
  await runFromPalette(page, 'New query tab');
  await runFromPalette(page, 'Rename query tab');
  // Long enough to truncate in the title bar, which the sidebar's 56 px leave mostly to the breadcrumb.
  await page
    .getByTestId('shell.dialog.input')
    .fill(
      'monthly revenue by region and channel, last quarter, against the same quarter a year before, by product',
    );
  await page.getByTestId('shell.dialog.confirm').click();

  const bar = page.getByTestId('shell.titlebar');
  expect((await bar.boundingBox())?.height).toBe(44);
  // UI hunt 4: the applet's name stays whole; the long tab crumb is the one cut.
  const appletName = page.getByTestId('shell.titlebar.crumb.applet').locator('span');
  expect(await appletName.evaluate((span) => span.scrollWidth <= span.clientWidth)).toBe(true);
  const crumbsBox = await page.getByTestId('shell.titlebar.breadcrumb').boundingBox();
  expect(crumbsBox && crumbsBox.y >= 0 && crumbsBox.y + crumbsBox.height <= 44).toBe(true);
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

  // Below 900 px the sidebar collapses to icons (UI-1); Search is an icon with its words as its name, and still
  // opens the palette.
  await expect(page.getByTestId('shell.switcher')).toHaveAttribute('data-collapsed', '');
  expect((await page.getByTestId('shell.switcher').boundingBox())?.width).toBe(56);
  const search = page.getByTestId('shell.nav.search');
  expect((await search.boundingBox())?.width).toBeLessThanOrEqual(40);
  await expect(search).toHaveAccessibleName('Search or run a command');
  await page.screenshot({ path: testInfo.outputPath('titlebar-640.png') });
  await search.click();
  await expect(page.getByTestId('shell.palette.input')).toBeFocused();
});

for (const size of [14, 16]) {
  test(`at ${size} px text every sidebar line keeps its icon and its words on one line, uncut`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openApp(page, app, { scenario: 'projects', settings: { 'appearance.uiFontSize': size } });
    const lines = page.getByTestId('shell.switcher').locator('button');
    expect(await lines.count()).toBeGreaterThan(5);
    for (const line of await lines.all()) {
      const id = await line.getAttribute('data-testid');
      // One line: the 34 px row holds the icon and the words without wrapping, and nothing is cut by an ellipsis.
      const fit = await line.evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        icon: el.querySelector('svg')?.getBoundingClientRect().width ?? 0,
        cut: [...el.querySelectorAll('span')].some((span) => span.scrollWidth > span.clientWidth + 0.5),
      }));
      if (id?.startsWith('projects.')) continue;
      expect(fit.height, `${id} height`).toBeLessThanOrEqual(34);
      expect(fit.icon, `${id} icon`).toBe(16);
      expect(fit.cut, `${id} is cut`).toBe(false);
    }
  });
}

test('at 1280 px the sidebar has words, Search its palette shortcut, and the title bar drags', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  expect((await page.getByTestId('shell.switcher').boundingBox())?.width).toBe(232);
  const search = page.getByTestId('shell.nav.search');
  await expect(search).toContainText('Search');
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
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`the sidebar with words, Home first (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    const settings = { 'appearance.theme': kind, [pick]: theme } as const;
    // The sidebar always shows (maintainer, 2026-10-15), with words (UI design pass §1.1).
    await openApp(page, app, { settings, home: true });
    const home = page.getByTestId('shell.rail.home');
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
  test(`the status bar is the content panel's last row, so the sidebar never moves (${theme})`, async ({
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
    // The content panel beside the sidebar, with the workspace sidebar hidden.
    await page.keyboard.press('ControlOrMeta+B');
    await expect(page.getByTestId('shell.sidebar')).toHaveCount(0);
    await corner('corner-no-sidebar');
    await page.keyboard.press('ControlOrMeta+B');
    await expect(page.getByTestId('shell.sidebar')).toBeVisible();

    // The sidebar runs to the window's bottom; the bar is the last row inside the content panel (its 1 px border).
    const rail = await page.getByTestId('shell.switcher').boundingBox();
    expect(rail && rail.y + rail.height).toBe(height);
    const panel = await page.getByTestId('shell.applet.database').boundingBox();
    const box = await bar.boundingBox();
    expect(panel && box).toBeTruthy();
    expect(Math.abs(box!.x - (panel!.x + 1))).toBeLessThanOrEqual(1);
    expect(Math.abs(box!.y + box!.height - (panel!.y + panel!.height - 1))).toBeLessThanOrEqual(1);
    expect(box!.height).toBe(30);

    // Switching applets, or closing the connection, takes the bar away and moves nothing on the sidebar.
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
    expect(Math.abs(home!.y + home!.height - (panel!.y + panel!.height - 1))).toBeLessThanOrEqual(1);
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
  // The centre holds the tabs and the bottom panel; the workspace sidebar sits beside it, past a hairline.
  const inset = page.getByTestId('shell.inset');
  await expect(inset.getByTestId('shell.tabs')).toBeVisible();
  await expect(inset.getByTestId('shell.sidebar')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+J');
  await expect(inset.getByTestId('shell.panel.bottom')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+B');
  // The right panel sits past another hairline.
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

// UI hunt 4 (#5): a side panel coming or going laid the group out again from the sizes at mount, snapping the other
// side panel back, and that size was saved. Each keeps the width it was dragged to, and only dragged widths are saved.
test('showing or hiding one side panel keeps the other’s dragged width, also after a reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  await openSqlite(page);
  const sidebar = async (): Promise<number> => (await size(page, 'shell.sidebar')).width;
  const right = async (): Promise<number> => (await size(page, 'shell.panel.right')).width;
  // The group lays out in percent, so a width put back can land a pixel off.
  const near = (read: () => Promise<number>, width: number) => async (): Promise<number> =>
    Math.abs((await read()) - width);

  const start = await sidebar();
  await drag(page, 'shell.sidebar.handle', 80, 0);
  await expect.poll(sidebar).toBeGreaterThan(start + 60);
  const dragged = await sidebar();
  await page.keyboard.press('ControlOrMeta+Alt+B');
  await expect(page.getByTestId('shell.panel.right')).toBeVisible();
  await expect.poll(near(sidebar, dragged)).toBeLessThanOrEqual(1);

  const opened = await right();
  await drag(page, 'shell.panel.right.handle', -100, 0);
  await expect.poll(right).toBeGreaterThan(opened + 80);
  const widened = await right();
  await page.keyboard.press('ControlOrMeta+B');
  await expect(page.getByTestId('shell.sidebar')).toHaveCount(0);
  await expect.poll(near(right, widened)).toBeLessThanOrEqual(1);
  await page.keyboard.press('ControlOrMeta+B');
  await expect.poll(near(sidebar, dragged)).toBeLessThanOrEqual(1);
  await expect.poll(near(right, widened)).toBeLessThanOrEqual(1);

  await page.waitForTimeout(1500);
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  if ((await page.getByTestId('shell.sidebar').count()) === 0) await openSqlite(page);
  await expect.poll(near(sidebar, dragged)).toBeLessThanOrEqual(1);
  await expect.poll(near(right, widened)).toBeLessThanOrEqual(1);
});

// Hunt 5, F10: at 1000×700 the side panels kept their widths and left the editor 113 px. They give way now, the right
// panel first, so the centre keeps 320 px down to the window's 800×500 minimum, with Run in sight (#927's compact
// header); a wider window gives the saved widths back.
test('the side panels give way so the editor keeps a usable width down to 800×500', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openApp(page, app);
  await openSqlite(page);
  await page.getByRole('button', { name: 'New query', exact: true }).click();
  await expect(page.getByTestId('query.editor')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+B');
  await expect(page.getByTestId('shell.panel.right')).toBeVisible();
  const width = async (testId: string): Promise<number> => (await size(page, testId)).width;
  const saved = { sidebar: await width('shell.sidebar'), right: await width('shell.panel.right') };

  for (const [w, h] of [
    [1000, 700],
    [800, 500],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect.poll(() => width('shell.inset')).toBeGreaterThanOrEqual(318);
    expect(await width('shell.sidebar')).toBeGreaterThanOrEqual(180);
    expect(await width('shell.panel.right')).toBeGreaterThanOrEqual(198);
    expect(await width('query.editor')).toBeGreaterThan(240);
    const run = await page.getByTestId('query.toolbar.run').boundingBox();
    expect((run?.x ?? w) + (run?.width ?? 0)).toBeLessThanOrEqual(w);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => width('shell.sidebar')).toBe(saved.sidebar);
  await expect.poll(() => width('shell.panel.right')).toBe(saved.right);
});

// UI hunt 4 (#2): tables opened past the strip's end, or ⌘T's new query, stayed out of sight; the strip scrolls just
// enough to show the front tab whole whenever one opens or comes forward. Calm-UI pass: the end tabs are scrolled past
// fades out, and neither does while every tab shows.
test('the tab strip shows the front tab whole as tabs open and come forward', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  await openSqlite(page);
  const tabs = page.locator('[data-testid="shell.tabs"] [role="tab"]');
  const tablist = page.getByTestId('shell.tabs').getByRole('tablist');
  const frontInView = async (): Promise<boolean> => {
    const [tab, list] = [
      await page.locator('[data-testid="shell.tabs"] [role="tab"][aria-selected="true"]').boundingBox(),
      await tablist.boundingBox(),
    ];
    return !!tab && !!list && tab.x >= list.x - 1 && tab.x + tab.width <= list.x + list.width + 1;
  };
  const tables = [
    'newsletter_subscribers',
    'product_suppliers',
    'currency_rates',
    'order_items',
    'product_images',
  ];
  const fade = (): Promise<string> => tablist.evaluate((list) => getComputedStyle(list).maskImage);
  for (const [index, table] of [...tables, 'addresses', 'categories'].entries()) {
    await openTable(page, table);
    await expect(tabs).toHaveCount(index + 1);
    await expect.poll(frontInView).toBe(true);
    if (index === 0) expect(await fade()).toBe('none');
  }
  expect(await tablist.evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(true);
  // Scrolled to the last tab: the start fades, the end doesn't.
  await expect.poll(fade).toMatch(/^linear-gradient\(to right, (rgba\(0, 0, 0, 0\)|transparent)/);

  await page.keyboard.press('ControlOrMeta+T');
  await expect(tabs).toHaveCount(8);
  await expect.poll(frontInView).toBe(true);

  // → on the last tab wraps to the first, which comes forward from out of sight.
  await page.locator('[data-testid="shell.tabs"] [role="tab"][aria-selected="true"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
  await expect.poll(frontInView).toBe(true);
  // Back at the start: the end fades instead.
  await expect
    .poll(fade)
    .toMatch(
      /^linear-gradient\(to right, (?!transparent|rgba\(0, 0, 0, 0\)).*(rgba\(0, 0, 0, 0\)|transparent)\)$/,
    );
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
