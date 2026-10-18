import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from './_harness';

// Run-code C4 task 7 (run-code design §6, §7 "Mock core"): the code applet on the mock's `code` scenario. The showcase
// run renders the model tree, three queries and a dump; the toolbar stays on one line at 640 px; Run and Cancel work
// from the keyboard; axe passes. Screenshots in Graphite and Graphite Light go to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const USERS = '0191f0a0-0000-7000-8000-00000000d001';
const SCRATCH = '0191f0a0-0000-7000-8000-00000000d003';

/** Opens the app on the code scenario with shop · Local active, and shows the code applet. */
async function openCode(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'code', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toContainText('Local');
  await page.getByTestId('shell.switcher.code').click();
  await expect(page.getByTestId('code.sidebar.section.project')).toBeVisible();
}

async function openScratchpad(page: Page, id: string): Promise<void> {
  await page.getByTestId(`code.sidebar.item.${id}`).click();
  await expect(page.getByTestId('code.toolbar')).toBeVisible();
  await expect(page.getByTestId('code.editor')).toBeVisible();
}

async function runShowcase(page: Page): Promise<void> {
  await openScratchpad(page, USERS);
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.status.outcome')).toBeVisible();
}

test('the showcase run renders the model tree, three queries and a dump', async ({ page }) => {
  await openCode(page);
  await runShowcase(page);
  await expect(page.getByTestId('code.value.root.summary')).toHaveText('App\\Models\\User #42');
  await page.getByTestId('code.value.root.posts.toggle').click();
  await expect(page.getByTestId('code.value.root.posts.summary')).toHaveText('Collection (3)');
  await expect(page.getByTestId('code.output.tab.queries')).toContainText('3');
  await page.getByTestId('code.output.tab.queries').click();
  await expect(page.locator('[data-testid^="code.queries."][data-testid$=".sql"]')).toHaveCount(3);
  await page.getByTestId('code.output.tab.dumps').click();
  await expect(page.getByTestId('code.dumps.0')).toBeVisible();
  await expect(page.getByTestId('code.status.php')).toContainText('8.3.12');
});

test('at 640 px the toolbar stays on one line and the chip truncates with a title', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 640, height: 600 });
  await openCode(page);
  await openScratchpad(page, USERS);
  // One line: every control sits inside the toolbar's single row, side by side, none over another.
  const toolbar = await page.getByTestId('code.toolbar').boundingBox();
  const controls = [
    'code.target.trigger',
    'code.toolbar.run',
    'code.toolbar.cancel',
    'code.toolbar.rollback',
    'code.toolbar.history',
  ];
  let right = (toolbar?.x ?? 0) - 1;
  for (const id of controls) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box, id).not.toBeNull();
    const top = box?.y ?? 0;
    expect(top, id).toBeGreaterThanOrEqual(toolbar?.y ?? 0);
    expect(top + (box?.height ?? 0), id).toBeLessThanOrEqual((toolbar?.y ?? 0) + (toolbar?.height ?? 0));
    expect(box?.x ?? 0, `${id} starts after the control before it`).toBeGreaterThanOrEqual(right);
    right = (box?.x ?? 0) + (box?.width ?? 0);
  }
  expect(right, 'the last control ends inside the toolbar').toBeLessThanOrEqual(
    (toolbar?.x ?? 0) + (toolbar?.width ?? 0) + 1,
  );
  expect((await page.getByTestId('code.target.trigger').boundingBox())?.width).toBeGreaterThanOrEqual(90);
  expect(toolbar?.height ?? 0).toBeLessThan(48);
  // The chip gives way first, and its full text is its title.
  const chip = page.getByTestId('code.target.trigger');
  await expect(chip).toHaveAttribute('title', /Local · docker laravel\.test/);
  await page.screenshot({ path: testInfo.outputPath('code-640.png') });
});

test('runs and cancels from the keyboard alone', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, SCRATCH);
  await page.locator('[data-testid="code.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('sleep(60);');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('code.toolbar.cancel')).toBeEnabled();
  await expect(page.locator('[data-testid="code.editor"] .cm-content')).toHaveText('sleep(60);');
  await page.keyboard.press('ControlOrMeta+.');
  await expect(page.getByTestId('code.status.outcome')).toHaveText('Cancelled');
});

test('the code applet passes axe with a run on screen', async ({ page }) => {
  await openCode(page);
  await runShowcase(page);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openCode(page, { 'appearance.theme': kind, [pick]: theme });
    await expect(page.getByTestId('code.welcome')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-welcome-${theme}.png`) });
    await runShowcase(page);
    await page.getByTestId('code.value.root.posts.toggle').click();
    await page.screenshot({ path: testInfo.outputPath(`code-result-${theme}.png`) });
    await page.getByTestId('code.output.tab.queries').click();
    await page.screenshot({ path: testInfo.outputPath(`code-queries-${theme}.png`) });
    await page.getByTestId('code.target.trigger').click();
    await expect(page.getByTestId('code.target.environment.production')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-target-${theme}.png`) });
  });
}
