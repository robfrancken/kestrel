// Temporary: a screenshot tour of the main screens for the calm-UI pass. Not committed.
import { expect } from '@playwright/test';

import { chooseProject, type MockApp, openApp, test } from './_harness';
import { openSqlite, openTable, runQuery } from './a11y/screens';

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const USERS = '0191f0a0-0000-7000-8000-00000000d001';
const OUT = process.env['TOUR_OUT'] ?? 'test-results/tour';

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});
test.use({ viewport: { width: 1440, height: 900 } });

const shot = (page: import('@playwright/test').Page, name: string) =>
  page.screenshot({ path: `${OUT}/${name}.png` });

test('database', async ({ page }) => {
  await openApp(page, app);
  await openSqlite(page);
  await shot(page, 'db-1-open');
  for (const table of ['customers', 'orders', 'order_items', 'products', 'categories', 'newsletter_subscribers'])
    await openTable(page, table);
  await shot(page, 'db-2-tables');
  await page.keyboard.press('ControlOrMeta+T');
  await runQuery(page, 'SELECT * FROM customers');
  await shot(page, 'db-3-query');
});

test('database in a Project', async ({ page }) => {
  await openApp(page, app, { scenario: 'code' });
  await chooseProject(page, SHOP);
  await page.getByTestId('shell.switcher.database').click();
  await page.waitForTimeout(800);
  await shot(page, 'db-4-project-list');
  await openSqlite(page).catch(() => undefined);
  await page.waitForTimeout(800);
  await shot(page, 'db-5-project-open');
});

test('code', async ({ page }) => {
  await openApp(page, app, { scenario: 'code' });
  await chooseProject(page, SHOP);
  await page.getByTestId('shell.switcher.code').click();
  await page.getByTestId(`code.sidebar.item.${USERS}`).click();
  await expect(page.getByTestId('code.editor')).toBeVisible();
  await shot(page, 'code-1-scratchpad');
  await page.getByTestId('code.toolbar.run').click();
  await page.waitForTimeout(2500);
  await shot(page, 'code-2-ran');
});

test('applets and settings', async ({ page }) => {
  await openApp(page, app, { scenario: 'sites' });
  await chooseProject(page, SHOP);
  for (const id of ['sites', 'review', 'deploy']) {
    await page.getByTestId(`shell.switcher.${id}`).click();
    await page.waitForTimeout(3000);
    await shot(page, `applet-${id}`);
  }
});

test('deploy screens', async ({ page }) => {
  test.setTimeout(180_000);
  if (process.env['TOUR_DARK']) await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { scenario: 'deploy' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'deploy-1-staging');
  for (const tab of ['releases', 'recipe', 'checks', 'logs', 'ci']) {
    await page.getByTestId(`deploy.tabs.${tab}`).click();
    await page.waitForTimeout(1500);
    await shot(page, `deploy-2-${tab}`);
  }
  await page.getByTestId('deploy.tabs.activity').click();
  await page.getByTestId('deploy.activity.row.dep_seed_staging_2').click();
  await page.waitForTimeout(1500);
  await shot(page, 'deploy-3-failed-run');
  await page.getByTestId('deploy.run.back').click().catch(() => undefined);
  await page.getByTestId('deploy.sidebar.target.staging').click();
  await page.getByTestId('deploy.toolbar.deploy').click();
  await page.waitForTimeout(800);
  await shot(page, 'deploy-4-sheet');
  await page.getByTestId('deploy.sheet.start').click();
  await expect(page.getByTestId('deploy.plan')).toBeVisible();
  await page.waitForTimeout(2500);
  await shot(page, 'deploy-5-plan');
  await page.getByTestId('deploy.sidebar.server.0191f0a0-0000-7000-8000-00000000c002').click();
  await expect(page.getByTestId('deploy.server')).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'deploy-6-server');
  for (const tab of ['sites', 'firewall', 'activity']) {
    await page.getByTestId(`deploy.server.tabs.${tab}`).click();
    await page.waitForTimeout(1200);
    await shot(page, `deploy-7-server-${tab}`);
  }
});

test('review screens', async ({ page }) => {
  test.setTimeout(180_000);
  if (process.env['TOUR_DARK']) await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { scenario: 'review' });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await expect(page.getByTestId('review.view')).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'review-1-list');
  await page.getByTestId('review.pulls.item.128').click();
  await expect(page.getByTestId('review.session.header')).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'review-2-pull');
  await page.getByTestId('review.preflight.rules').click().catch(() => undefined);
  await page.waitForTimeout(800);
  await shot(page, 'review-3-preflight');
  await page.keyboard.press('Escape');
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, 'review-4-session');
});

test('sites screens', async ({ page }) => {
  test.setTimeout(180_000);
  if (process.env['TOUR_DARK']) await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { scenario: 'sites' });
  await chooseProject(page, SHOP);
  await page.getByTestId('shell.switcher.sites').click();
  await page.waitForTimeout(2500);
  for (const tab of ['logs', 'requests', 'services', 'recipe', 'settings']) {
    await page.getByTestId(`sites.tabs.${tab}`).click().catch(() => undefined);
    await page.waitForTimeout(1500);
    await shot(page, `sites-${tab}`);
  }
});

import { SCREENS } from './a11y/screens';

for (const screen of SCREENS) {
  test(`screen: ${screen.name}`, async ({ page }) => {
    const kind = process.env['TOUR_DARK'] ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    await openApp(page, app, { scenario: screen.scenario, settings: { ...screen.settings, 'appearance.theme': kind } });
    await screen.open(page);
    await page.waitForTimeout(400);
    await shot(page, `s-${kind}-${screen.name.replace(/[^a-z0-9]+/gi, '-')}`);
  });
}

test('tabs at 1200', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await openApp(page, app);
  await openSqlite(page);
  for (const table of ['customers', 'orders', 'order_items', 'products', 'categories', 'newsletter_subscribers', 'product_suppliers', 'currency_rates'])
    await openTable(page, table);
  await shot(page, 'tabs-1200');
});

test('home with a project', async ({ page }) => {
  await openApp(page, app, { scenario: 'sites' });
  await chooseProject(page, SHOP);
  await page.getByTestId('shell.rail.home').click();
  await page.waitForTimeout(2500);
  await shot(page, 'home-project');
});
