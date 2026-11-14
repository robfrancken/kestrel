import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// WP 15.25 (deploy Phase 4 plan §3.5, PR 9; DEPLOY-42): the Server page's Heartbeats tab on the mock's `deploy`
// scenario, where shop-staging has a heartbeat `shop` that pings after the nightly backup. The tab shows each
// heartbeat's host and `•••• set`, never its URL, and its last ping (2.63.0); the form refuses a URL the Server can't ping on its field; a new
// heartbeat goes through Review changes and Apply's dialog, and appears once its job ends; Send a test ping and Remove
// go through the sheet too; and the tab with its form passes axe.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const STAGING = '0191f0a0-0000-7000-8000-00000000c002';
const PING = 'https://hc.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';

/** Opens shop-staging's Server page at its Heartbeats tab. */
async function openHeartbeats(page: Page): Promise<void> {
  await openApp(page, app, { scenario: 'deploy' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId(`deploy.sidebar.server.${STAGING}`).click();
  await expect(page.getByTestId('deploy.server.overview.os')).toBeVisible();
  await page.getByTestId('deploy.server.tabs.heartbeats').click();
  await expect(page.getByTestId('deploy.server.heartbeats.shop')).toBeVisible();
}

const field = (page: Page, name: string) => page.getByTestId(`deploy.server.heartbeats.form.${name}`);

test('lists each heartbeat by its host, never its URL', async ({ page }) => {
  await openHeartbeats(page);
  await expect(page.getByTestId('deploy.server.heartbeats.shop.url')).toHaveText(
    '•••• set · ping.example.com',
  );
  await expect(page.getByTestId('deploy.server.heartbeats.shop.when')).toHaveText(
    'After backup shop, and when it fails',
  );
  // When the Server last pinged, and that it got through (2.63.0).
  await expect(page.getByTestId('deploy.server.heartbeats.shop.lastPing')).toHaveText(
    /^Last ping .+ · Got through$/,
  );
  await expect(page.locator('body')).not.toContainText('0f3c5d7e');
});

test('the form refuses a URL on its field, then a new heartbeat goes through the change set', async ({
  page,
}) => {
  await openHeartbeats(page);
  await page.getByTestId('deploy.server.heartbeats.add').click();
  await field(page, 'slug').fill('app');
  await field(page, 'url').fill('http://hc.example.com/x');
  await expect(field(page, 'url.error')).toBeVisible();
  await expect(field(page, 'url')).toHaveAttribute('aria-invalid', 'true');
  await field(page, 'review').click();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);

  await field(page, 'url').fill(PING);
  await expect(page.locator('[data-testid$=".error"]')).toHaveCount(0);
  await field(page, 'review').click();
  await expect(page.getByTestId('deploy.changes.request')).toHaveText('Heartbeat · install · app');
  await expect(page.locator('body')).not.toContainText('5b2f8c1e');
  await page.getByTestId('deploy.changes.apply').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.job.state')).toHaveText('Succeeded', { timeout: 30_000 });
  await page.getByTestId('deploy.server.tabs.heartbeats').click();
  await expect(page.getByTestId('deploy.server.heartbeats.app.when')).toHaveText('Every 5 minutes');
  await expect(page.getByTestId('deploy.server.heartbeats.app.url')).toHaveText('•••• set · hc.example.com');
});

test('Send a test ping and Remove each open the change set first', async ({ page }) => {
  await openHeartbeats(page);
  await page.getByTestId('deploy.server.heartbeats.shop.start').click();
  await expect(page.getByTestId('deploy.changes.request')).toHaveText('Heartbeat · start · shop');
  await page.getByTestId('deploy.changes.discard').click();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);
  await page.getByTestId('deploy.server.heartbeats.shop.remove').click();
  await expect(page.getByTestId('deploy.changes.request')).toHaveText('Heartbeat · remove · shop');
  await page.getByTestId('deploy.changes.apply').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.job.state')).toHaveText('Succeeded', { timeout: 30_000 });
  await page.getByTestId('deploy.server.tabs.heartbeats').click();
  // A remove that succeeded forgets its URL too (2.41.0), so nothing is left to list.
  await expect(page.getByTestId('deploy.server.heartbeats.shop')).toHaveCount(0);
  await expect(page.getByTestId('deploy.server.heartbeats.empty')).toBeVisible();
});

test('the tab and its form pass axe', async ({ page }) => {
  await openHeartbeats(page);
  await page.getByTestId('deploy.server.heartbeats.add').click();
  await field(page, 'url').fill('http://x');
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(serious).toEqual([]);
});
