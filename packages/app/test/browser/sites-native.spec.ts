import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, type MockApp, openApp, test } from './_harness';
import { siteTab } from './_harness/sites';

// WP 13.17c (local sites Phase 3 plan §3.3, PR 12): the native services panel on the mock's `sites` scenario, a Mac
// where Postgres 18 is installed and running, MySQL and Mailpit can be installed, and MariaDB and Redis have no build.
// Open in database fills quick connect's form with the loopback URL; MySQL installs, then starts; Redis says to use a
// Compose service; Mailpit shows its unread count and Open mail opens its loopback UI; deleting data needs the id
// typed; shop's Services tab lists the MySQL its .env points at. Keyboard-only, axe, and screenshots in Graphite and
// Graphite Light to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';

async function openSites(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings });
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.sidebar')).toBeVisible();
}

async function openPanel(page: Page): Promise<void> {
  await page.getByTestId('sites.native.open').click();
  await expect(page.getByTestId('sites.native.panel')).toBeVisible();
  await expect(page.getByTestId('sites.native.postgres-18.state')).toBeVisible();
}

const row = (page: Page, id: string) => page.getByTestId(`sites.native.${id}`);

async function install(page: Page, id: string): Promise<void> {
  await page.getByTestId(`sites.native.${id}.install`).click();
  await expect(page.getByTestId('sites.runtimes.confirm.dialog')).toBeVisible();
  await page.getByTestId('sites.runtimes.confirm').click();
  await expect(row(page, id)).toHaveAttribute('data-state', 'stopped', { timeout: 15_000 });
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('Postgres runs, and Open in database fills quick connect with its loopback URL', async ({ page }) => {
  await openSites(page);
  await openPanel(page);
  await expect(row(page, 'postgres-18')).toHaveAttribute('data-state', 'running');
  await expect(row(page, 'postgres-18')).toContainText('127.0.0.1:5432');
  await page.getByTestId('sites.native.postgres-18.openDatabase').click();
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  await expect(page.getByTestId('connections.form.engine.postgres')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('connections.form.field.host')).toHaveValue('127.0.0.1');
  await page.getByTestId('connections.form.more.toggle').click();
  await expect(page.getByTestId('connections.form.field.port')).toHaveValue('5432');
  await expect(page.getByTestId('connections.form.field.user')).toHaveValue('postgres');
});

test('MySQL offers Install, then Start; Redis has no build here and points to Compose', async ({ page }) => {
  await openSites(page);
  await openPanel(page);
  await expect(page.getByTestId('sites.native.mysql-8.4.start')).toHaveCount(0);
  await install(page, 'mysql-8.4');
  await page.getByTestId('sites.native.mysql-8.4.start').click();
  await expect(row(page, 'mysql-8.4')).toHaveAttribute('data-state', 'running');
  await expect(page.getByTestId('sites.native.mysql-8.4.stop')).toBeVisible();

  await expect(row(page, 'redis-9')).toContainText('Compose');
  await expect(page.getByTestId('sites.native.redis-9.install')).toHaveCount(0);
  await expect(page.getByTestId('sites.native.redis-9.start')).toHaveCount(0);
});

test('Mailpit shows its unread count, and Open mail opens its loopback UI', async ({ page }) => {
  await openSites(page);
  await openPanel(page);
  await install(page, 'mailpit-1');
  await page.getByTestId('sites.native.mailpit-1.start').click();
  await expect(page.getByTestId('sites.native.mailpit-1.unread')).toHaveText('3 unread');
  const opened = page.waitForEvent('popup').then((popup) => popup.url());
  await page.getByTestId('sites.native.mailpit-1.openMail').click();
  expect(await opened).toBe('http://127.0.0.1:8025/');
});

test('deleting an instance’s data needs its id typed', async ({ page }) => {
  await openSites(page);
  await openPanel(page);
  await page.getByTestId('sites.native.postgres-18.remove').click();
  await page.getByTestId('sites.native.remove.data').click();
  const confirm = page.getByTestId('sites.native.remove.confirm');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('sites.native.remove.typed').fill('postgres');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('sites.native.remove.typed').fill('postgres-18');
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('sites.native.remove.dialog')).toBeHidden();
  await expect(row(page, 'postgres-18')).toHaveAttribute('data-state', 'stopped');
});

test('shop’s Services tab lists the native MySQL its .env points at', async ({ page }) => {
  await openSites(page);
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await siteTab(page, 'services');
  await expect(page.getByTestId('sites.services.native.mysql-8.4')).toContainText('MySQL 8.4');
  await page.getByTestId('sites.services.native.open').click();
  await expect(page.getByTestId('sites.native.panel')).toBeVisible();
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page);
  await page.getByTestId('sites.native.open').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.native.panel')).toBeVisible();
  await page.getByTestId('sites.native.postgres-18.logs').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.native.log')).toContainText('ready to accept connections');
  await page.getByTestId('sites.native.postgres-18.stop').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('shell.dialog.confirm').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'postgres-18')).toHaveAttribute('data-state', 'stopped');
  await page.getByTestId('sites.native.postgres-18.start').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'postgres-18')).toHaveAttribute('data-state', 'running');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.native.panel')).toBeHidden();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { 'appearance.theme': kind, [pick]: theme });
    await openPanel(page);
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-native-${theme}.png`) });
    await page.getByTestId('sites.native.postgres-18.remove').click();
    await page.getByTestId('sites.native.remove.data').click();
    await expect(page.getByTestId('sites.native.remove.typed')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-native-remove-${theme}.png`) });
  });
}
