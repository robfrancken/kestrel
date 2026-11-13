import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { siteTab } from './_harness/sites';

// WP 13.15c (local sites Phase 3 plan §3.1, PR 4): the runtimes panel and the install actions, on the mock's `sites`
// scenario (PHP 8.4, Node 22.21 and Postgres 18 installed, Postgres running) and `sites-nophp` (no PHP anywhere, so
// the php rung offers the manifest's PHP). Nothing downloads before a confirmation that names its host and size. The
// mock plays an install in a few of its 20 ms steps, so the page's clock stops first and each test moves it on.
// Keyboard-only, axe, and screenshots in Graphite and Graphite Light to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const SHOP = '0191f0a0-0000-7000-8000-00000000e001';

async function openSites(
  page: Page,
  options: { scenario?: string; project?: boolean; settings?: Record<string, unknown> } = {},
): Promise<void> {
  await page.clock.install();
  await openApp(page, app, { scenario: options.scenario ?? 'sites', settings: options.settings ?? {} });
  if (options.project) {
    await page.getByTestId('projects.picker.trigger').click();
    await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
    await expect(page.getByTestId('projects.picker.trigger')).toHaveAccessibleName(
      /^Project: (?!No Project$)/,
    );
  }
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.sidebar')).toBeVisible();
}

async function openRuntimes(page: Page): Promise<void> {
  await page.getByTestId('sites.runtimes.open').click();
  await expect(page.getByTestId('sites.runtimes.panel')).toBeVisible();
}

const row = (page: Page, id: string) => page.getByTestId(`sites.runtimes.row.${id}`);

/** Stops the page's clock: the mock's install steps then wait for `step`. */
async function pause(page: Page): Promise<void> {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
}
const step = (page: Page, ms: number) => page.clock.runFor(ms);

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('lists what is installed and what can be, each download with its size, host and licence', async ({
  page,
}) => {
  await openSites(page);
  await openRuntimes(page);
  await expect(row(page, 'php-8.4.23')).toContainText('Installed');
  await expect(row(page, 'php-8.4.23.install')).toHaveCount(0);
  const next = row(page, 'php-8.5.8');
  await expect(next).toContainText('PHP 8.5.8');
  await expect(next).toContainText('22.1 MB');
  await expect(next).toContainText('dl.static-php.dev');
  await expect(next).toContainText('PHP-3.01');
  await expect(row(page, 'php-8.5.8.install')).toBeVisible();
  expect(await serious(page)).toEqual([]);
});

test('Install asks first, naming the host and the size, then shows its progress until installed', async ({
  page,
}) => {
  await openSites(page);
  await openRuntimes(page);
  await row(page, 'php-8.5.8.install').click();
  const dialog = page.getByTestId('sites.runtimes.confirm.dialog');
  await expect(dialog).toContainText('PHP 8.5.8');
  await expect(dialog).toContainText('22.1 MB');
  await expect(dialog).toContainText('dl.static-php.dev');
  await pause(page);
  await page.getByTestId('sites.runtimes.confirm').click();
  await expect(dialog).toBeHidden();
  await step(page, 50);
  await expect(row(page, 'php-8.5.8.progress')).toBeVisible();
  await expect(row(page, 'php-8.5.8')).toContainText('Downloading');
  await expect(row(page, 'php-8.5.8.install')).toHaveCount(0);
  await step(page, 300);
  await expect(row(page, 'php-8.5.8')).toContainText('Installed');
  await expect(row(page, 'php-8.5.8.progress')).toHaveCount(0);
  await expect(row(page, 'php-8.5.8.remove')).toBeEnabled();
});

test('the confirmation’s Cancel downloads nothing, and Cancel during an install returns the row to available', async ({
  page,
}) => {
  await openSites(page);
  await openRuntimes(page);
  await row(page, 'php-8.5.8.install').click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('sites.runtimes.confirm.dialog')).toBeHidden();
  await expect(row(page, 'php-8.5.8.install')).toBeVisible();

  await row(page, 'php-8.5.8.install').click();
  await pause(page);
  await page.getByTestId('sites.runtimes.confirm').click();
  await step(page, 30);
  await expect(row(page, 'php-8.5.8.progress')).toBeVisible();
  await row(page, 'php-8.5.8.cancel').click();
  await expect(row(page, 'php-8.5.8.install')).toBeVisible();
  await step(page, 300);
  await expect(row(page, 'php-8.5.8')).not.toContainText('Installed');
});

test('Remove is off with “In use” while a native service runs on it, and removes what nothing uses', async ({
  page,
}) => {
  await openSites(page);
  await openRuntimes(page);
  // Postgres 18 runs as the scenario's native service.
  await expect(row(page, 'postgres-18.6.1')).toContainText('In use');
  await expect(row(page, 'postgres-18.6.1.remove')).toBeDisabled();
  await row(page, 'php-8.4.23.remove').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(row(page, 'php-8.4.23.install')).toBeVisible();
});

test('Update installs the newer build of the line beside the old one, after the same confirmation', async ({
  page,
}) => {
  await openSites(page);
  await openRuntimes(page);
  await expect(row(page, 'node-22.21.1.update')).toContainText('22.22.0');
  await row(page, 'node-22.21.1.update').click();
  const dialog = page.getByTestId('sites.runtimes.confirm.dialog');
  await expect(dialog).toContainText('Node.js 22.22.0');
  await expect(dialog).toContainText('nodejs.org');
  await page.getByTestId('sites.runtimes.confirm').click();
  await step(page, 400);
  await expect(row(page, 'node-22.22.0')).toContainText('Installed');
  await expect(row(page, 'node-22.21.1')).toContainText('Installed');
});

test('the php rung’s action gets the PHP the site accepts, after the same confirmation', async ({ page }) => {
  await openSites(page, { scenario: 'sites-nophp', project: true });
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await siteTab(page, 'overview');
  const action = page.getByTestId('sites.health.php.action');
  await expect(action).toHaveText('Get PHP 8.5.8');
  await action.click();
  const dialog = page.getByTestId('sites.runtimes.confirm.dialog');
  await expect(dialog).toContainText('22.1 MB');
  await pause(page);
  await page.getByTestId('sites.runtimes.confirm').click();
  // The panel opens on the install, which the user can follow or cancel.
  await expect(page.getByTestId('sites.runtimes.panel')).toBeVisible();
  await step(page, 50);
  await expect(row(page, 'php-8.5.8.progress')).toBeVisible();
  await step(page, 300);
  await expect(row(page, 'php-8.5.8')).toContainText('Installed');
});

test('Settings’ Get PHP opens the runtimes panel', async ({ page }) => {
  await openSites(page, { project: true });
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await siteTab(page, 'settings');
  await page.getByTestId('sites.settings.getPhp').click();
  await expect(page.getByTestId('sites.runtimes.panel')).toBeVisible();
  await expect(row(page, 'php-8.5.8')).toBeVisible();
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page);
  await page.getByTestId('sites.runtimes.open').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.runtimes.panel')).toBeVisible();
  await row(page, 'php-8.5.8.install').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.runtimes.confirm')).toBeFocused();
  await page.keyboard.press('Enter');
  await step(page, 400);
  await expect(row(page, 'php-8.5.8')).toContainText('Installed');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.runtimes.panel')).toBeHidden();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { settings: { 'appearance.theme': kind, [pick]: theme } });
    await openRuntimes(page);
    await page.screenshot({ path: testInfo.outputPath(`sites-runtimes-${theme}.png`) });
    await row(page, 'php-8.5.8.install').click();
    await page.screenshot({ path: testInfo.outputPath(`sites-runtimes-confirm-${theme}.png`) });
    await pause(page);
    await page.getByTestId('sites.runtimes.confirm').click();
    await step(page, 50);
    await expect(row(page, 'php-8.5.8.progress')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`sites-runtimes-progress-${theme}.png`) });
  });
}
