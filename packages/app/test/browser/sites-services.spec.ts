import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, type MockApp, openApp, test } from './_harness';
import { openSiteDetails, showSiteChecks, siteTab } from './_harness/sites';

// WP 13.12c (local sites design §8, §10.4, §11.1): the health ladder with the first failing rung's one action and
// Check migrations, the Services tab (start, stop, one-shot logs as text, Add services with its .env lines and Copy, no
// Docker as a plain state), the read-only Laravel log, and the header's direct URL, on the mock's `sites` scenario.
// Keyboard-only, axe, and screenshots in Graphite and Graphite Light to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const SHOP_PROJECT_ID = '0191f0a0-0000-7000-8000-00000000b001';
const SITES = {
  shop: '0191f0a0-0000-7000-8000-00000000e001',
  blog: '0191f0a0-0000-7000-8000-00000000e002',
  api: '0191f0a0-0000-7000-8000-00000000e003',
};

async function openSites(
  page: Page,
  options: { scenario?: string; project?: boolean; settings?: Record<string, unknown> } = {},
): Promise<void> {
  await openApp(page, app, { scenario: options.scenario ?? 'sites', settings: options.settings ?? {} });
  if (options.project) {
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
    await expect(page.getByTestId('projects.environment.trigger')).toHaveAccessibleName(
      'Environment: Local (Local)',
    );
  }
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.sidebar')).toBeVisible();
}

/** Shows a site from the sidebar, in its Project (UI-19): shop is shop's, api and blog are in none. */
async function showSite(page: Page, siteId: string, name: string): Promise<void> {
  await chooseProject(page, siteId === SITES.shop ? SHOP_PROJECT_ID : null);
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${siteId}`).click();
  await expect(page.getByTestId('sites.header.name')).toHaveText(name);
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test("the ladder marks the first failing rung with its one action; composer install follows task-vendor's log", async ({
  page,
}) => {
  await openSites(page);
  await showSite(page, SITES.api, 'api');
  // UI-6: the first failing rung is the page's one notice, with its action; the ladder shows under "N checks pass".
  await expect(page.getByTestId('sites.notice')).toContainText('vendor/ is missing');
  await showSiteChecks(page);
  const vendor = page.getByTestId('sites.health.vendor');
  await expect(vendor).toHaveAttribute('data-first', 'true');
  await expect(vendor).toContainText('vendor/ is missing');
  // One action: the later failing rungs (APP_KEY) wait their turn. Check migrations is no rung's fix.
  await expect(
    page.locator('[data-testid$=".action"]:not([data-testid="sites.health.migrations.action"])'),
  ).toHaveCount(1);
  expect(await serious(page)).toEqual([]);

  await page.getByTestId('sites.health.vendor.action').click();

  await expect(page.getByTestId('sites.tabs.logs')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('sites.logs.process.task-vendor')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('sites.logs.view')).toContainText('Generating optimized autoload files');
  // Once the task is done, vendor/ is there and the next rung (APP_KEY) is first, with its command to copy.
  await siteTab(page, 'overview');
  await showSiteChecks(page);
  await expect(page.getByTestId('sites.health.vendor')).toHaveAttribute('data-state', 'ok');
  await expect(page.getByTestId('sites.health.appKey')).toHaveAttribute('data-first', 'true');
  await expect(page.getByTestId('sites.health.appKey.action')).toHaveText('Copy the command');
});

test('Check migrations shows the count', async ({ page }) => {
  await openSites(page, { project: true });
  await showSiteChecks(page);
  const migrations = page.getByTestId('sites.health.migrations');
  await expect(migrations).toContainText('not checked');
  await page.getByTestId('sites.health.migrations.action').click();
  await expect(migrations).toContainText('Migrations pending: 2');
});

test('services start and stop, and their logs show as text', async ({ page }) => {
  await openSites(page, { project: true });
  await siteTab(page, 'services');
  await expect(page.getByTestId('sites.services.runtime')).toContainText('Docker');
  await expect(page.getByTestId('sites.services.source')).toContainText('compose.yaml');
  await expect(page.getByTestId('sites.services.mysql.ports')).toContainText('127.0.0.1:3306');
  expect(await serious(page)).toEqual([]);

  await page.getByTestId('sites.services.startAll').click();
  for (const name of ['mysql', 'redis', 'mailpit'])
    await expect(page.getByTestId(`sites.services.${name}`)).toContainText('Running');
  await expect(page.getByTestId('sites.services.startAll')).toHaveCount(0);

  await page.getByTestId('sites.services.redis.logs').click();
  const log = page.getByTestId('sites.services.log');
  await expect(log).toContainText('Ready to accept connections tcp');
  expect(await log.evaluate((el) => el.children.length)).toBe(0);

  await page.getByTestId('sites.services.redis.toggle').click();
  await expect(page.getByTestId('sites.services.redis')).toContainText('Stopped');
  await expect(page.getByTestId('sites.services.mysql')).toContainText('Running');
});

test('without Docker, the Services tab says so plainly, with no error toast', async ({ page }) => {
  await openSites(page, { scenario: 'sites-nodocker', project: true });
  await siteTab(page, 'services');
  await expect(page.getByTestId('sites.services.runtime')).toContainText('No Docker or Podman was found');
  await expect(page.getByTestId('sites.services.startAll')).toHaveCount(0);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  expect(await serious(page)).toEqual([]);
});

test('Add services writes nothing to the project and shows the .env lines with Copy', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openSites(page);
  await showSite(page, SITES.blog, 'blog');
  await siteTab(page, 'services');
  await expect(page.getByTestId('sites.services.source')).toContainText('No compose file');
  await page.getByTestId('sites.services.add').click();
  await page.getByTestId('sites.services.add.kind.postgres').click();
  await page.getByTestId('sites.services.add.kind.mailpit').click();
  expect(await serious(page)).toEqual([]);
  await page.getByTestId('sites.services.add.submit').click();

  await expect(page.getByTestId('sites.services.env.DB_CONNECTION')).toContainText('pgsql');
  await expect(page.getByTestId('sites.services.env.MAIL_PORT')).toContainText('1025');
  await page.getByTestId('sites.services.env.copy').click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain('DB_HOST=127.0.0.1\nDB_PORT=5432');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.services.source')).toContainText('own compose file');
  await expect(page.getByTestId('sites.services.postgres')).toBeVisible();
});

test('the Laravel log is in the Logs tab, with no Clear', async ({ page }) => {
  await openSites(page, { project: true });
  await siteTab(page, 'logs');
  await page.getByTestId('sites.logs.process.app').click();
  await expect(page.getByTestId('sites.logs.view')).toContainText('Undefined variable $refund');
  await expect(page.getByTestId('sites.logs.clear')).toHaveCount(0);
  await page.getByTestId('sites.logs.process.web').click();
  await expect(page.getByTestId('sites.logs.clear')).toBeVisible();
});

test('the header shows the direct loopback URL beside the *.localhost one', async ({ page }) => {
  await openSites(page, { project: true });
  await expect(page.getByTestId('sites.header.url')).toHaveText(/\.localhost:8180$/);
  await expect(page.getByTestId('sites.header.directUrl')).toHaveText(/^http:\/\/127\.0\.0\.1:\d+$/);
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page, { project: true });
  // The tabs are a tablist: Services comes before Recipe (the board's order).
  await openSiteDetails(page);
  await page.getByTestId('sites.tabs.recipe').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('sites.tabs.services')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('sites.services.mysql')).toBeVisible();
  await page.getByTestId('sites.services.mysql.toggle').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.services.mysql')).toContainText('Running');
  // Logs sits before the toggle in the row.
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByTestId('sites.services.mysql.logs')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.services.log')).toContainText('ready for connections');

  await showSite(page, SITES.blog, 'blog');
  await openSiteDetails(page);
  await page.getByTestId('sites.tabs.recipe').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('sites.tabs.services')).toHaveAttribute('data-state', 'active');
  await page.getByTestId('sites.services.add').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('sites.services.add.kind.redis').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('sites.services.add.kind.redis')).toHaveAttribute('data-state', 'checked');
  await page.getByTestId('sites.services.add.submit').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.services.env.REDIS_PORT')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.services.redis')).toBeVisible();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { project: true, settings: { 'appearance.theme': kind, [pick]: theme } });
    await expect(page.getByTestId('sites.header.directUrl')).toBeVisible();
    await showSiteChecks(page);
    await expect(page.getByTestId('sites.health.php')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-health-${theme}.png`) });
    await siteTab(page, 'services');
    await page.getByTestId('sites.services.mysql.toggle').click();
    await expect(page.getByTestId('sites.services.mysql')).toContainText('Running');
    await page.getByTestId('sites.services.mysql.logs').click();
    await expect(page.getByTestId('sites.services.log')).toContainText('ready for connections');
    await page.screenshot({ path: testInfo.outputPath(`sites-services-${theme}.png`) });
    await showSite(page, SITES.api, 'api');
    await siteTab(page, 'overview');
    await expect(page.getByTestId('sites.health.vendor.action')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-ladder-${theme}.png`) });
    await showSite(page, SITES.blog, 'blog');
    await siteTab(page, 'services');
    await page.getByTestId('sites.services.add').click();
    await page.getByTestId('sites.services.add.kind.mysql').click();
    await page.getByTestId('sites.services.add.submit').click();
    await expect(page.getByTestId('sites.services.env.DB_HOST')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-add-services-${theme}.png`) });
  });
}
