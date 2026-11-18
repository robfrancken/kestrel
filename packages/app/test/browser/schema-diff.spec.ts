import { expect, type Page } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from './_harness';
import { openConnection, openSqlite, PROD_EU } from './a11y/screens';

// WP 5.12 in a real browser on the mock core (DIFF-3, DIFF-6): compare from the palette, uncheck a difference and see
// the script follow, switch to the Laravel migration, apply on production through the typed connection name, and the
// banner when the target changed since the compare. Light and dark screenshots in test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';

/** Opens the Schema diff tab from the palette and compares, waiting for the tree. */
async function compare(page: Page): Promise<void> {
  await runFromPalette(page, 'New schema comparison…');
  await expect(page.getByTestId('schemaDiff.tab')).toBeVisible();
  await page.getByTestId('schemaDiff.compare').click();
  // UI-27: the result opens on Changes; the tree, DDL and script are under Details.
  await page.getByTestId('schemaDiff.view.details').click();
  await expect(page.getByTestId('schemaDiff.tree')).toBeVisible();
  await expect(page.getByTestId('schemaDiff.script.text')).toBeVisible();
}

/** Checks every difference, opens the review and applies. */
async function applyAll(page: Page): Promise<void> {
  await page.getByTestId('schemaDiff.tree.selectAll').click();
  await expect(page.getByTestId('schemaDiff.script.apply')).toBeEnabled();
  await page.getByTestId('schemaDiff.script.apply').click();
  await expect(page.getByTestId('schemaDiff.review')).toBeVisible();
  await page.getByTestId('schemaDiff.review.confirm').click();
}

test('compare, uncheck a difference, switch to Laravel, light and dark', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openSqlite(page);
  await compare(page);
  const script = page.getByTestId('schemaDiff.script.text');
  await expect(script).toContainText('audit_log');
  await expect(page.getByTestId('schemaDiff.tree.row.i6')).toHaveAttribute('aria-checked', 'false');
  await page.getByTestId('schemaDiff.tree.check.i1').click();
  await expect(page.getByTestId('schemaDiff.tree.row.i1')).toHaveAttribute('aria-checked', 'false');
  await expect(script).not.toContainText('audit_log');
  await page.getByTestId('schemaDiff.tree.row.i5').click();
  await expect(page.getByTestId('sql-diff-view')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('schema-diff-light.png') });

  await page.getByTestId('schemaDiff.script.format.laravel').click();
  await expect(script).toContainText('DB::unprepared');
  await expect(page.getByTestId('schemaDiff.script.openInQuery')).toBeDisabled();

  await runFromPalette(page, 'toggle theme');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('schema-diff-dark.png') });
  expect(errors).toEqual([]);
});

test('applying on production needs the typed connection name', async ({ page }, testInfo) => {
  await openApp(page, app);
  await openConnection(page, 'prod-eu', PROD_EU);
  await compare(page);
  await applyAll(page);
  const dialog = page.getByTestId('safety.confirm.dialog');
  await expect(dialog).toBeVisible();
  // The diff's own reason: a dropped enum value loses data.
  await expect(dialog).toContainText(/lose data/i);
  const confirm = page.getByTestId('safety.confirm.confirm');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('safety.confirm.typedName').fill('prod-eu');
  await page.screenshot({ path: testInfo.outputPath('schema-diff-typed-name.png') });
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId('schemaDiff.review')).toBeHidden();
  await expect(page.getByTestId('schemaDiff.summary')).toBeVisible();
});

test('a target that changed since the compare shows a banner with Compare again', async ({ page }) => {
  await openApp(page, app);
  await openConnection(page, 'staging-shop', STAGING_SHOP);
  await compare(page);
  await applyAll(page);
  await expect(page.getByTestId('schemaDiff.banner')).toContainText('changed since');
  await page.getByTestId('schemaDiff.banner.compare').click();
  await expect(page.getByTestId('schemaDiff.banner')).toBeHidden();
  await expect(page.getByTestId('schemaDiff.tree')).toBeVisible();
});
