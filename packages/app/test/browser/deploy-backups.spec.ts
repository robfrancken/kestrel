import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// WP 15.25 (deploy Phase 4 plan §3.4, PR 8; DEPLOY-41): the Server page's Backups tab on the mock's `deploy` scenario,
// where shop-staging has a nightly MySQL backup of `shop` with three dumps. The listing is text; the form refuses each
// bad value on its field; a new backup goes through Review changes and Apply's dialog, and appears once its job ends;
// Run now and Remove go through the sheet too; and the tab with its form passes axe.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const STAGING = '0191f0a0-0000-7000-8000-00000000c002';

/** Opens shop-staging's Server page at its Backups tab. */
async function openBackups(page: Page): Promise<void> {
  await openApp(page, app, { scenario: 'deploy' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId(`deploy.sidebar.server.${STAGING}`).click();
  await expect(page.getByTestId('deploy.server.overview.os')).toBeVisible();
  await page.getByTestId('deploy.server.tabs.backups').click();
  await expect(page.getByTestId('deploy.server.backups.shop')).toBeVisible();
}

const field = (page: Page, name: string) => page.getByTestId(`deploy.server.backups.form.${name}`);

test('lists each backup and its dumps as text', async ({ page }) => {
  await openBackups(page);
  await expect(page.getByTestId('deploy.server.backups.shop.settings')).toHaveText(
    'MySQL · shop · Daily at 03:15 · Keeps 7 dumps',
  );
  await expect(page.locator('[data-testid^="deploy.server.backups.shop.dump."]')).toHaveCount(3);
  await expect(page.getByTestId('deploy.server.backups.shop.dump.0')).toContainText('.sql.gz');
});

test('the form refuses each bad value on its field, then a new backup goes through the change set', async ({
  page,
}) => {
  await openBackups(page);
  await page.getByTestId('deploy.server.backups.add').click();
  await field(page, 'slug').fill('Nightly');
  await field(page, 'time').fill('25:00');
  await field(page, 'keep').fill('0');
  for (const name of ['slug', 'time', 'keep']) {
    await expect(field(page, `${name}.error`)).toBeVisible();
    await expect(field(page, name)).toHaveAttribute('aria-invalid', 'true');
  }
  await field(page, 'review').click();
  await expect(field(page, 'database.error')).toBeVisible();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);

  await field(page, 'slug').fill('nightly');
  await field(page, 'database').fill('shop');
  await field(page, 'time').fill('04:30');
  await field(page, 'keep').fill('14');
  await expect(page.locator('[data-testid$=".error"]')).toHaveCount(0);
  await field(page, 'review').click();
  await expect(page.getByTestId('deploy.changes.request')).toHaveText('Backup · install · nightly');
  await page.getByTestId('deploy.changes.apply').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.job.state')).toHaveText('Succeeded', { timeout: 30_000 });
  await page.getByTestId('deploy.server.tabs.backups').click();
  await expect(page.getByTestId('deploy.server.backups.nightly.settings')).toContainText('Daily at 04:30');
});

test('Run now and Remove each open the change set first', async ({ page }) => {
  await openBackups(page);
  await page.getByTestId('deploy.server.backups.shop.start').click();
  await expect(page.getByTestId('deploy.changes.request')).toHaveText('Backup · start · shop');
  await page.getByTestId('deploy.changes.discard').click();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);
  await page.getByTestId('deploy.server.backups.shop.remove').click();
  await expect(page.getByTestId('deploy.changes.warning.dataStays')).toContainText('dumps');
  await page.getByTestId('deploy.changes.apply').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.job.state')).toHaveText('Succeeded', { timeout: 30_000 });
  await page.getByTestId('deploy.server.tabs.backups').click();
  await expect(page.getByTestId('deploy.server.backups.empty')).toBeVisible();
});

test('the tab and its form pass axe', async ({ page }) => {
  await openBackups(page);
  await page.getByTestId('deploy.server.backups.add').click();
  await field(page, 'keep').fill('0');
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(serious).toEqual([]);
});

// UI design pass v2 (board OrbBackups): the environment's ··· menu opens Backups and heartbeats as a page, with its
// figures and "← Staging" back.
test('Staging’s Backups and heartbeats page shows the last backup and goes back, and passes axe', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'deploy' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId('deploy.toolbar.more').click();
  await page.getByTestId('deploy.toolbar.backups').click();
  await expect(page.getByTestId('deploy.server.backupsPage.stat.kept')).toBeVisible();
  await expect(page.getByTestId('deploy.server.backups.shop')).toBeVisible();
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(serious).toEqual([]);
  await page.getByTestId('deploy.server.backupsPage.back').click();
  await expect(page.getByTestId('deploy.target.staging')).toBeVisible();
});
