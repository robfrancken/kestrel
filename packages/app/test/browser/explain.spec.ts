import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';
import { openConnection, openSqlite, PROD_EU } from './a11y/screens';

// WP 5.9 (Visual EXPLAIN) in Chromium against the mock core, plan Task F1c: ⌥⌘E shows the Plan sub-tab, ANALYZE asks
// with the note and a cancelled confirmation keeps the plan, a keyboard-only walk through the tree, the details, Raw
// and Copy, and a 5,000-step plan that stays virtualised. Light and dark screenshots go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const editor = (page: Page) => page.locator('[data-testid="query.editor"] .cm-content');
const tree = (page: Page) => page.getByTestId('query.plan.tree');
const rows = (page: Page) => page.locator('[data-testid^="query.plan.row."]');

/** A new query tab with `sql`, the cursor in it, and its plan shown with ⌥⌘E. */
async function explain(page: Page, sql: string): Promise<void> {
  await runFromPalette(page, 'New query tab');
  await expect(editor(page)).toBeVisible();
  await editor(page).click();
  await page.keyboard.type(sql);
  await page.keyboard.press('ControlOrMeta+Alt+E');
  await expect(page.getByTestId('query.results.tab.plan')).toHaveAttribute('aria-selected', 'true');
  await expect(tree(page)).toBeVisible();
}

const activeRow = (page: Page) => tree(page).getAttribute('aria-activedescendant');

test('⌥⌘E shows the plan in three levels, and the keyboard alone walks it, its details, Raw and Copy', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.emulateMedia({ colorScheme: 'light' });
  await openSqlite(page);
  await explain(page, 'SELECT * FROM orders ORDER BY id');

  await expect(rows(page)).toHaveCount(4);
  await expect(page.getByTestId('query.plan.row.n1')).toHaveAttribute('aria-level', '1');
  await expect(page.getByTestId('query.plan.row.n2')).toHaveAttribute('aria-level', '2');
  await expect(page.getByTestId('query.plan.row.n3')).toHaveAttribute('aria-level', '3');
  await expect(page.getByTestId('query.plan.highlight.n3.seqScanLarge')).toBeVisible();
  await expect(page.getByTestId('query.plan.summary')).toContainText('4 steps');
  // SQLite has no ANALYZE.
  await expect(page.getByTestId('query.plan.toolbar.analyze')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('plan-light.png') });

  // The tree: ↓ moves, ← collapses, → expands, Enter selects and the details follow.
  await tree(page).focus();
  await page.keyboard.press('ArrowDown');
  expect(await activeRow(page)).toMatch(/n2$/);
  await page.keyboard.press('ArrowLeft');
  await expect(rows(page)).toHaveCount(2);
  await page.keyboard.press('ArrowRight');
  await expect(rows(page)).toHaveCount(4);
  await page.keyboard.press('ArrowDown');
  expect(await activeRow(page)).toMatch(/n3$/);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('query.plan.row.n3')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('query.plan.details.highlight.seqScanLarge')).toBeVisible();
  await expect(page.getByTestId('query.plan.details')).toContainText('orders');

  // Raw, through the Plan / Text switch.
  await page.getByTestId('query.plan.view.raw').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('query.plan.raw')).toContainText('SCAN');
  await expect(tree(page)).toHaveCount(0);

  // Copy as JSON, from the ··· menu.
  await page.getByTestId('query.plan.toolbar.more').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('query.plan.copy.json')).toBeVisible();
  await page.getByTestId('query.plan.copy.json').focus();
  await page.keyboard.press('Enter');
  await expect
    .poll(
      async () =>
        JSON.parse(await page.evaluate(() => navigator.clipboard.readText())) as { engine?: string },
    )
    .toMatchObject({ engine: 'sqlite' });

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.getByTestId('query.plan.view.diagram').click();
  await expect(tree(page)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('plan-dark.png') });
  expect(errors).toEqual([]);
});

test('the flame graph walks from the keyboard, the statistics list steps and tables, and Export writes an SVG', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'prod-eu', PROD_EU);
  await explain(page, 'SELECT * FROM orders ORDER BY id');

  // The flame layout: a rect per step (or a "+N" rect for those too narrow), the highlighted scan in the warning fill.
  await page.getByTestId('query.plan.toolbar.more').click();
  await page.getByTestId('query.plan.toolbar.layout.flame').click();
  const flame = page.getByTestId('query.plan.flame');
  await expect(flame).toBeVisible();
  await expect(tree(page)).toHaveCount(0);
  await expect(flame.locator('[role="treeitem"]')).toHaveCount(4);
  await expect(page.getByTestId('query.plan.flame.n3')).toHaveAttribute('data-highlighted', 'true');
  await flame.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  expect(await flame.getAttribute('aria-activedescendant')).toMatch(/n3$/);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('query.plan.details')).toContainText('orders');
  await page.screenshot({ path: testInfo.outputPath('flame-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('flame-dark.png') });

  // Statistics, by step type and by table.
  await page.getByTestId('query.plan.toolbar.more').click();
  await page.getByTestId('query.plan.view.byType').click();
  await expect(page.getByTestId('query.plan.stats.byType')).toContainText('Seq Scan');
  await page.getByTestId('query.plan.toolbar.more').click();
  await page.getByTestId('query.plan.view.byTable').click();
  await expect(page.getByTestId('query.plan.stats.byTable')).toContainText('public.orders');
  await page.screenshot({ path: testInfo.outputPath('stats-dark.png') });

  // Export the flame graph as SVG: a browser has no save dialog, so a prompt asks for the path.
  await page.getByTestId('query.plan.toolbar.more').click();
  await page.getByTestId('query.plan.export.svg').click();
  const input = page.getByTestId('shell.dialog.input');
  await expect(input).toBeVisible();
  await input.fill('/home/me/plan.svg');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByText('Exported the plan to /home/me/plan.svg')).toBeVisible();
  expect(errors).toEqual([]);
});

test('ANALYZE of a write asks with the note, and Cancel keeps the plan-only view', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openConnection(page, 'prod-eu', PROD_EU);
  await explain(page, "UPDATE orders SET status = 'paid' WHERE id = 1");
  // A plan-only explain of a write asks nothing.
  await expect(page.getByTestId('safety.confirm.dialog')).toHaveCount(0);
  await expect(page.getByTestId('query.plan.summary')).toContainText('Estimated, without running it');

  await page.getByTestId('query.plan.toolbar.analyze').click();
  const dialog = page.getByTestId('safety.confirm.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('safety.confirm.note')).toContainText('EXPLAIN ANALYZE runs the statement');
  await page.getByTestId('safety.confirm.cancel').click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('query.plan.summary')).toContainText('Estimated, without running it');
  await expect(rows(page).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('a 5,000-step plan stays virtualised while it scrolls', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors, scenario: 'bigPlan' });
  await openSqlite(page);
  await explain(page, 'SELECT * FROM orders');
  await expect(tree(page)).toHaveAttribute('aria-rowcount', '5001');
  expect(await rows(page).count()).toBeLessThan(100);

  await tree(page).focus();
  await page.keyboard.press('End');
  await expect(tree(page).locator('[role="row"][aria-rowindex="5001"]')).toBeVisible();
  expect(await rows(page).count()).toBeLessThan(100);
  await page.keyboard.press('Home');
  await expect(page.getByTestId('query.plan.row.n1')).toBeVisible();
  await tree(page).hover();
  await page.mouse.wheel(0, 3_000);
  await expect(page.getByTestId('query.plan.row.n1')).toHaveCount(0);
  expect(await rows(page).count()).toBeLessThan(100);
  expect(errors).toEqual([]);
});

test("at 800 × 500 the query tab's header is compact, and the plan gets room under the editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openApp(page, app, { scenario: 'bigPlan' });
  await openSqlite(page);
  await explain(page, 'SELECT * FROM orders');
  // The title bar and the status bar already name the connection, its environment and its safety level.
  await expect(page.getByTestId('query.header.status')).toBeHidden();
  const root = await page.getByTestId('query.plan.root').boundingBox();
  expect(root?.height).toBeGreaterThanOrEqual(60);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('query.header.status')).toBeVisible();
});

test('at 1280 × 800 the step tree makes room for the details panel, so the Cost column stays in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app, { scenario: 'bigPlan' });
  await openSqlite(page);
  await explain(page, 'SELECT * FROM orders');
  await rows(page).first().click();
  const details = await page.getByTestId('query.plan.details').boundingBox();
  expect(await tree(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const cost = await rows(page).first().locator('[role="gridcell"]').last().boundingBox();
  expect((cost?.x ?? 0) + (cost?.width ?? 0)).toBeLessThanOrEqual(details?.x ?? 0);
});
