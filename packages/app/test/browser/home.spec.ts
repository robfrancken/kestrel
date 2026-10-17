import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { brand } from '@suite/brand';
import type { Settings } from '@suite/contracts';

import { openApp, runFromPalette, startMockApp, type MockApp } from './_harness';
import { LOCAL_SQLITE, openTable } from './a11y/screens';

// Home (home design §2–§4, approved canvas): the start screen with its contributed sections, its first run, hover
// states, the way back and forth, the keyboard, a narrow window, and axe in Graphite and Graphite Light × crisp and
// soft. Screenshots of Home and the first run in both themes go to test-results/.

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

const THEMES = [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const;

function themed(theme: string, kind: 'dark' | 'light', shape: 'crisp' | 'soft' = 'crisp'): Partial<Settings> {
  const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
  return { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape };
}

const sectionIds = (page: Page): Promise<string[]> =>
  page
    .locator('section[data-testid^="home.section."]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));

for (const [theme, kind] of THEMES) {
  test(`Home with Projects, databases, servers and activity (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    await openApp(page, app, {
      scenario: 'projects',
      home: true,
      settings: { ...themed(theme, kind), 'labs.projects': true },
    });
    const home = page.getByTestId('shell.home');
    await expect(home).toBeVisible();
    await expect(page.getByRole('main', { name: 'Home' })).toBeVisible();
    await expect(page.getByTestId('shell.titlebar.crumb.home')).toHaveText(brand.name);
    await expect(page.getByTestId('shell.rail.home')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('[data-testid^="home.card.event."]').first()).toBeVisible();
    expect(await sectionIds(page)).toEqual([
      'home.section.projects',
      'home.section.databases',
      'home.section.activity',
      'home.section.servers',
    ]);
    await expect(page.locator('[data-testid$=".counts"]').first()).toBeVisible();
    // Recent activity sits in the narrow column beside Databases.
    const databases = await page.getByTestId('home.section.databases').boundingBox();
    const activity = await page.getByTestId('home.section.activity').boundingBox();
    expect(activity && databases && activity.x > databases.x + databases.width).toBe(true);
    expect(activity?.y).toBeCloseTo(databases?.y ?? -1, 0);
    await page.mouse.move(0, 0);
    await page.screenshot({ path: testInfo.outputPath(`home-${theme}.png`), fullPage: true });
  });

  test(`Home's first run: the welcome, three ways to start and two shortcuts (${theme})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    await openApp(page, app, { scenario: 'empty', home: true, settings: themed(theme, kind) });
    const empty = page.getByTestId('home.empty');
    await expect(empty).toBeVisible();
    await expect(page.locator('section[data-testid^="home.section."]')).toHaveCount(0);
    await expect(page.getByTestId('home.empty.title')).toHaveText(`Welcome to ${brand.name}`);
    await expect(page.locator('[data-testid^="home.empty.path."]')).toHaveCount(3);
    await expect(page.getByTestId('home.empty.hints').locator('kbd')).toHaveCount(2);
    await page.screenshot({ path: testInfo.outputPath(`home-first-run-${theme}.png`) });
    await page.getByTestId('home.empty.action.connect').click();
    await expect(page.getByTestId('connections.form')).toBeVisible();
  });
}

test("hovering shows a Project card's quick actions and a row's Open ↵", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await openApp(page, app, { scenario: 'projects', home: true, settings: { 'labs.projects': true } });
  const card = page.locator('button[data-testid^="home.card.project."]').first();
  const id = (await card.getAttribute('data-testid')) ?? '';
  const actions = page.getByTestId(`${id}.actions`);
  const timeline = page.getByTestId(`${id}.timeline`);
  await expect(actions).toHaveCSS('opacity', '0');
  await card.hover();
  await expect(actions).toHaveCSS('opacity', '1');
  await timeline.click();
  await expect(page.getByTestId('projects.timeline')).toBeVisible();
  await page.keyboard.press('Escape');

  const row = page.getByTestId(`home.card.connection.${LOCAL_SQLITE}`);
  await expect(row.getByText('Open')).toBeHidden();
  await row.hover();
  await expect(row.getByText('Open')).toBeVisible();
  await expect(page.getByTestId(`home.card.connection.${LOCAL_SQLITE}.opened`)).toBeHidden();
});

test('a card opens its connection, ⌘⌥0 goes Home and ⌘⌥1 back, and the editor keeps its text', async ({
  page,
}) => {
  // Review Focus 2.
  await openApp(page, app, { home: true });
  await page.getByTestId(`home.card.connection.${LOCAL_SQLITE}`).click();
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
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
  await page.getByTestId(`home.card.connection.${LOCAL_SQLITE}`).click();
  await expect(page.getByTestId('explorer.header.name')).toHaveText('local.sqlite');
  await openTable(page, 'customers');
  await page.keyboard.press('ControlOrMeta+Alt+0');
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await openTable(page, 'customers');
  await expect(page.getByTestId('shell.home')).toHaveCount(0);
});

test('the keyboard walks Home in reading order', async ({ page }) => {
  // Review Focus 3.
  await page.setViewportSize({ width: 1280, height: 860 });
  await openApp(page, app, { scenario: 'projects', home: true, settings: { 'labs.projects': true } });
  await expect(page.locator('[data-testid^="home.card.event."]').first()).toBeVisible();
  const order: string[] = [];
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press('Tab');
    order.push(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? ''));
  }
  const first = (prefix: string): number => order.findIndex((id) => id.startsWith(prefix));
  const sequence = [
    'shell.rail.home',
    'shell.switcher.database',
    'home.search',
    'home.action.newProject',
    'home.action.newConnection',
    'home.link.projects',
    'home.card.project.',
    'home.card.connection.',
    'home.link.activity',
    'home.card.event.',
    'home.link.servers',
    'home.card.server.',
  ].map(first);
  expect(
    sequence.every((index) => index >= 0),
    order.join(', '),
  ).toBe(true);
  expect([...sequence].sort((a, b) => a - b)).toEqual(sequence);
});

test('at 640 px the cards reflow to fit, without a horizontal scroll', async ({ page }, testInfo) => {
  // Review Focus 5.
  await page.setViewportSize({ width: 640, height: 900 });
  await openApp(page, app, { scenario: 'projects', home: true, settings: { 'labs.projects': true } });
  const cards = page.locator('[data-testid^="home.card."]');
  await expect(page.locator('[data-testid^="home.card.event."]').first()).toBeVisible();
  const scroller = page.getByTestId('shell.home');
  const right = await scroller.evaluate((el) => el.getBoundingClientRect().right);
  const edges = await cards.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
  expect(edges.every((edge) => edge <= right + 0.5)).toBe(true);
  expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Recent activity stacks under Databases.
  const databases = await page.getByTestId('home.section.databases').boundingBox();
  const activity = await page.getByTestId('home.section.activity').boundingBox();
  expect(activity && databases && activity.y >= databases.y + databases.height).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('home-640.png') });
});

for (const [theme, kind] of THEMES)
  for (const shape of ['crisp', 'soft'] as const)
    for (const scenario of ['projects', 'empty'] as const)
      test(`axe: Home, ${scenario} (${theme}, ${shape})`, async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
        await openApp(page, app, {
          scenario,
          home: true,
          settings: { ...themed(theme, kind, shape), 'labs.projects': true },
        });
        await expect(
          page.getByTestId(scenario === 'empty' ? 'home.empty' : 'home.section.databases'),
        ).toBeVisible();
        if (scenario === 'projects')
          await expect(page.locator('[data-testid^="home.card.event."]').first()).toBeVisible();
        const results = await new AxeBuilder({ page }).analyze();
        const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
        expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual(
          [],
        );
      });
