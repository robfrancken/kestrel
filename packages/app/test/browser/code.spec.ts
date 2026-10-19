import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Run-code C4 task 7 (run-code design §6, §7 "Mock core"): the code applet on the mock's `code` scenario. The showcase
// run renders the model tree, three queries and a dump; the toolbar stays on one line at 640 px; Run and Cancel work
// from the keyboard; axe passes. Screenshots in Graphite and Graphite Light go to test-results/ for the pull request.
// Code C8a task 6 (query-lens design §9): the lens on the canned N+1 run, the level defaults, a Dry run's Writes tab
// and Apply through the safety ladder's dialog, the dry-run-first message, lint diagnostics, and axe on the new views.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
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

/** Replaces the editor's text (typed as one insertion, so brackets aren't closed twice). */
async function setCode(page: Page, code: string): Promise<void> {
  await page.locator('[data-testid="code.editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(code);
  await expect(page.locator('[data-testid="code.editor"] .cm-content')).toHaveText(code);
}

async function chooseEnvironment(page: Page, key: string): Promise<void> {
  await page.getByTestId('code.target.trigger').click();
  await page.getByTestId(`code.target.environment.${key}`).click();
  await expect(page.getByTestId('code.target.trigger')).toContainText(
    key === 'production' ? 'Production' : 'Local',
  );
}

const N_PLUS_ONE = 'User::all()->each(fn ($u) => $u->posts->count());';
const DELETE = "User::where('email', 'linus@example.test')->delete();";

/** Runs the canned N+1 run in users on shop · Local and shows its Queries tab. */
async function runNPlusOne(page: Page): Promise<void> {
  await openScratchpad(page, USERS);
  await setCode(page, N_PLUS_ONE);
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.status.outcome')).toBeVisible();
  await page.getByTestId('code.output.tab.queries').click();
}

/** A Dry run of a delete in users on shop · Production, approved in the ladder's dialog; shows its Writes tab. */
async function dryRunDelete(page: Page): Promise<void> {
  await openScratchpad(page, USERS);
  await chooseEnvironment(page, 'production');
  await setCode(page, DELETE);
  await page.getByTestId('code.level.dryRun').click();
  await page.getByTestId('code.toolbar.run').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('code.status.rolledBack')).toBeVisible();
  await page.getByTestId('code.output.tab.writes').click();
}

const serious = async (page: Page, include?: string): Promise<string[]> => {
  const builder = new AxeBuilder({ page });
  const results = await (include ? builder.include(include) : builder).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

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
  // With a lint finding, the widest the toolbar gets.
  await setCode(page, 'User::truncate();');
  await expect(page.getByTestId('code.toolbar.lint')).toBeVisible();
  // One line: every control sits inside the toolbar's single row, side by side, none over another.
  const toolbar = await page.getByTestId('code.toolbar').boundingBox();
  const controls = [
    'code.target.trigger',
    'code.toolbar.run',
    'code.level.group',
    'code.level.help',
    'code.toolbar.lint',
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
  expect(await serious(page)).toEqual([]);
});

test('the lens sums up the N+1 run, folds its group and marks line 1', async ({ page }) => {
  await openCode(page);
  await runNPlusOne(page);
  await expect(page.getByTestId('code.queries.summary')).toHaveText(
    '4 queries · 2 duplicates (N+1 on posts) · 2 ms',
  );
  await expect(page.getByTestId('code.queries.group.0.label')).toHaveText('posts · ×3 · 1.5 ms');
  await expect(page.getByTestId('code.queries.1')).toHaveCount(0);
  await page.getByTestId('code.queries.group.0.toggle').click();
  await expect(page.getByTestId('code.queries.1.badge.n1')).toBeVisible();
  const marker = page.getByTestId('code.editor.lens.1');
  await expect(marker).toHaveText('▲4');
  await expect(marker).toHaveAttribute('data-warn', 'true');
  await expect(page.getByTestId('code.status.lens')).toHaveText(
    '4 queries · 2 duplicates (N+1 on posts) · 2 ms',
  );
  expect(await serious(page)).toEqual([]);
});

test('production starts Read-only and local at Write', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await expect(page.getByTestId('code.level.write')).toHaveAttribute('data-state', 'on');
  await chooseEnvironment(page, 'production');
  await expect(page.getByTestId('code.level.readOnly')).toHaveAttribute('data-state', 'on');
  await page.getByTestId('code.level.help').click();
  await expect(page.getByTestId('code.level.helpPanel')).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await chooseEnvironment(page, 'local');
  await expect(page.getByTestId('code.level.write')).toHaveAttribute('data-state', 'on');
});

test("a Dry run lists its writes, and Apply goes through the ladder's dialog", async ({ page }) => {
  await openCode(page);
  await dryRunDelete(page);
  await expect(page.getByTestId('code.writes.0.text')).toHaveText('would delete 1 row in users');
  await expect(page.getByTestId('code.apply.warning')).toContainText('happen again');
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('code.apply').click();
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('code.status.applied')).toHaveText('applied');
  await page.getByTestId('code.output.tab.writes').click();
  await expect(page.getByTestId('code.writes.0.text')).toHaveText('deleted 1 row in users');
});

test('a Write on production says it needs a dry run first, and starts nothing', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await chooseEnvironment(page, 'production');
  await setCode(page, DELETE);
  await page.getByTestId('code.level.write').click();
  await page.getByTestId('code.toolbar.run').click();
  await expect(page.getByTestId('code.refusal')).toContainText('This environment needs a dry run first.');
  await expect(page.getByTestId('projects.confirm')).toHaveCount(0);
  await expect(page.getByTestId('code.status.outcome')).toHaveCount(0);
  await page.getByTestId('code.refusal.dryRun').click();
  await expect(page.getByTestId('code.level.dryRun')).toHaveAttribute('data-state', 'on');
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
});

test('the lint marks User::truncate() and counts it in the toolbar', async ({ page }) => {
  await openCode(page);
  await openScratchpad(page, USERS);
  await setCode(page, 'User::truncate();');
  await expect(page.locator('[data-testid="code.editor"] .cm-lintRange-error')).toHaveCount(1);
  await expect(page.getByTestId('code.toolbar.lint')).toHaveText('1');
  await page.getByTestId('code.toolbar.lint').click();
  await expect(page.getByTestId('code.toolbar.lint.0')).toContainText('Truncates a table');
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
    await page.keyboard.press('Escape');
    // Query-lens design §8: the N+1 group, the level control with its help, and a Dry run's Writes tab.
    await setCode(page, N_PLUS_ONE);
    await page.getByTestId('code.toolbar.run').click();
    await expect(page.getByTestId('code.status.lens')).toBeVisible();
    await page.getByTestId('code.output.tab.queries').click();
    await page.getByTestId('code.queries.group.0.toggle').click();
    await page.screenshot({ path: testInfo.outputPath(`code-lens-${theme}.png`) });
    await chooseEnvironment(page, 'production');
    await page.getByTestId('code.level.help').click();
    await expect(page.getByTestId('code.level.helpPanel')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-levels-${theme}.png`) });
    await page.keyboard.press('Escape');
    await setCode(page, DELETE);
    await page.getByTestId('code.level.dryRun').click();
    await page.getByTestId('code.toolbar.run').click();
    await page.getByTestId('projects.confirm.run').click();
    await expect(page.getByTestId('code.status.rolledBack')).toBeVisible();
    await page.getByTestId('code.output.tab.writes').click();
    await expect(page.getByTestId('code.apply')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`code-writes-${theme}.png`) });
  });
}
