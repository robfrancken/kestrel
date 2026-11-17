import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import type { Settings } from '@suite/contracts';

import { openApp, runFromPalette, test, type MockApp } from './_harness';
import { openSqlite, openTable } from './a11y/screens';

// Home (UI design pass §3, boards Home and FirstRun): the window's Project with its tools, its notice and "Lately"; the
// welcome before there is a Project; the way back and forth, the keyboard, a narrow window, and axe in Graphite and
// Graphite Light × crisp and soft. Screenshots of Home and the welcome in both themes go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const THEMES = [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const;
const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

function themed(theme: string, kind: 'dark' | 'light', shape: 'crisp' | 'soft' = 'crisp'): Partial<Settings> {
  const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
  return { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape };
}

/** Opens the app on Home with shop as the window's Project. */
async function openShop(page: Page, settings: Partial<Settings> = {}): Promise<void> {
  await openApp(page, app, {
    scenario: 'projects',
    home: true,
    settings: { ...settings, 'labs.projects': true },
  });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await expect(page.getByTestId('home.header')).toBeVisible();
  await expect(page.locator('[data-testid^="home.event."]').first()).toBeVisible();
}

for (const [theme, kind] of THEMES) {
  test(`Home for a Project: its header, its tools and Lately (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    await openShop(page, themed(theme, kind));
    await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
    await expect(page.getByTestId('shell.titlebar.crumb.home')).toHaveText(brand.name);
    await expect(page.getByTestId('shell.rail.home')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('home.title')).toHaveText('shop');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('shop');
    await expect(page.getByTestId('home.section.tools').locator('ul > li')).toHaveCount(5);
    await expect(page.locator('[data-testid^="home.event."]')).toHaveCount(3);
    // At most one notice.
    expect(await page.locator('[data-testid="home.notice"]').count()).toBeLessThanOrEqual(1);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: testInfo.outputPath(`home-${theme}.png`), fullPage: true });
  });

  test(`the welcome: a title, its choices and the local line (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    await openApp(page, app, { scenario: 'empty', home: true, settings: themed(theme, kind) });
    await expect(page.getByTestId('home.empty')).toBeVisible();
    await expect(page.getByTestId('home.header')).toHaveCount(0);
    await expect(page.getByTestId('home.empty.title')).toHaveText(`Welcome to ${brand.name}`);
    await expect(page.getByTestId('projects.switcher.name')).toHaveText('No Project yet');
    const choices = page.locator('[data-testid^="home.empty.action."]');
    await expect(choices.first()).toHaveAttribute('data-testid', 'home.empty.action.project');
    await expect(page.getByTestId('home.empty.local')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`home-first-run-${theme}.png`) });
    await page.getByTestId('home.empty.action.connect').click();
    await expect(page.getByTestId('connections.form')).toBeVisible();
  });
}

test('a row opens its applet, and Project settings the overview', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openShop(page);
  await page.getByTestId('home.tool.sites').click();
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
  await expect(page.getByTestId('shell.switcher.sites')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('ControlOrMeta+Alt+0');
  await page.getByTestId('home.action.projectSettings').click();
  await expect(page.getByTestId('projects.overview')).toBeVisible();
});

test('⌘⌥0 goes Home and ⌘⌥1 back, and the editor keeps its text', async ({ page }) => {
  // Review Focus 2.
  await openApp(page, app, { home: true });
  await openSqlite(page);
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
  await runFromPalette(page, 'New query tab');
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await editor.focus();
  await page.keyboard.type('SELECT 42;');
  const activeTab = page.getByTestId('shell.tabs').getByRole('tab', { selected: true });
  const title = await activeTab.innerText();

  await page.keyboard.press('ControlOrMeta+Alt+0');
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await expect(page.getByTestId('shell.switcher.database')).not.toHaveAttribute('aria-current', 'page');
  // Review Focus 3: tab commands leave the hidden tab alone.
  await page.keyboard.press('ControlOrMeta+W');
  await page.keyboard.press('ControlOrMeta+Alt+1');
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
  await expect(editor).toContainText('SELECT 42;');
  await expect(activeTab).toHaveText(title);
});

test('Open Anything on the table already on screen leaves Home for it', async ({ page }) => {
  // Review Focus 1: the tab is reopened in place, with the same id.
  await openApp(page, app, { home: true });
  await openSqlite(page);
  await openTable(page, 'customers');
  await page.keyboard.press('ControlOrMeta+Alt+0');
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await openTable(page, 'customers');
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
});

test('the keyboard walks Home in reading order', async ({ page }) => {
  // Review Focus 3.
  await page.setViewportSize({ width: 1280, height: 860 });
  await openShop(page);
  const order: string[] = [];
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''));
  }
  const first = (prefix: string): number => order.findIndex((id) => id.startsWith(prefix));
  const sequence = [
    'shell.rail.home',
    'shell.switcher.database',
    'home.action.projectSettings',
    'home.tool.database',
    'home.tool.deploy',
    'home.link.activity',
  ].map(first);
  expect(
    sequence.every((index) => index >= 0),
    order.join(', '),
  ).toBe(true);
  expect([...sequence].sort((a, b) => a - b)).toEqual(sequence);
});

test('at 640 px Home fits, without a horizontal scroll', async ({ page }, testInfo) => {
  // Review Focus 5.
  await page.setViewportSize({ width: 640, height: 900 });
  await openShop(page);
  const scroller = page.getByTestId('shell.home');
  const right = await scroller.evaluate((el) => el.getBoundingClientRect().right);
  const edges = await page
    .locator('[data-testid^="home.tool."]')
    .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
  expect(edges.every((edge) => edge <= right + 0.5)).toBe(true);
  expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('home-640.png') });
});

// The second UI hunt, findings 1, 1b and 2: at the smallest window with a Project open, a long tool state stays in its
// chip, Settings stays in the sidebar's reach, and reaching it never scrolls the window's frame or its title bar.
test('at 800 × 500 with a Project, a long state stays in its chip and Settings stays in reach', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openShop(page);
  const state = page.getByTestId('home.tool.review.state');
  await expect(state).toHaveAttribute('title', /.+/);
  expect(await state.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('home-800x500.png') });

  const settings = page.getByTestId('shell.switcher.settings');
  await settings.focus();
  await settings.click();
  await expect(page.getByTestId('settings.view')).toBeVisible();
  const box = await settings.boundingBox();
  expect(box && box.y >= 0 && box.y + box.height <= 500).toBe(true);
  expect(await page.getByTestId('shell.root').evaluate((el) => el.scrollTop)).toBe(0);
  expect((await page.getByTestId('shell.titlebar').boundingBox())?.y).toBe(0);
});

for (const [theme, kind] of THEMES)
  for (const shape of ['crisp', 'soft'] as const)
    for (const scenario of ['projects', 'empty'] as const)
      test(`axe: Home, ${scenario} (${theme}, ${shape})`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
        if (scenario === 'projects') await openShop(page, themed(theme, kind, shape));
        else {
          await openApp(page, app, { scenario, home: true, settings: themed(theme, kind, shape) });
          await expect(page.getByTestId('home.empty')).toBeVisible();
        }
        const results = await new AxeBuilder({ page }).analyze();
        const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual(
          [],
        );
      });
