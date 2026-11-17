import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, settingsEntry, test } from './_harness';

// WP 5.2 PR 6 (plan §3.9; PLUG-7) on the mock's `plugins` scenario: Settings → Drivers lists the five drivers the
// registry has, installs an update with its progress, says a declined install won't be asked about again until a
// restart, and the engine picker links to it. Light and dark screenshots go to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

async function openDrivers(page: Page): Promise<void> {
  await runFromPalette(page, 'Open settings');
  await settingsEntry(page, 'drivers').click();
  await expect(page.getByTestId('plugins.tabs')).toBeVisible();
}

test('lists the five drivers, and installs csv-files 0.2.0 with its progress', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'plugins', errors });
  await openDrivers(page);
  await expect(page.getByTestId('plugins.intro')).toContainText('raw.githubusercontent.com');
  await expect(page.getByTestId('plugins.tab.installed')).toHaveText('Installed · 1 update');
  await page.getByTestId('plugins.tab.available').click();
  for (const id of ['csv-files', 'decline-me', 'duck-tales', 'evil', 'old-proto'])
    await expect(page.getByTestId(`plugins.row.${id}`)).toBeVisible();
  await expect(page.getByTestId('plugins.row.duck-tales.conformance')).toHaveText('Fails 2 checks');
  await page.screenshot({ path: testInfo.outputPath('drivers-light.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('drivers-dark.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });

  await page.getByTestId('plugins.row.csv-files.update').click();
  const progress = page.locator('[data-testid^="plugins.progress."][data-state]');
  await expect(progress).toHaveCount(1);
  await expect(progress).toHaveAttribute('data-state', 'done');
  await expect(progress).toContainText('Installed');
  await expect(page.getByTestId('plugins.row.csv-files.version')).toContainText('0.2.0');
  await expect(page.getByTestId('plugins.row.csv-files.update')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("at 1280 px an installed driver's text keeps its width: the badge and Update go under it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app, { scenario: 'plugins' });
  await openDrivers(page);
  const version = page.getByTestId('plugins.row.csv-files.version');
  await expect(version).toBeVisible();
  const badge = await page.getByTestId('plugins.row.csv-files.conformance').boundingBox();
  const publisher = await page.getByTestId('plugins.row.csv-files.publisher').boundingBox();
  expect(await version.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // "by The Octocat" on one line, and the badge below the text, not beside it.
  expect(publisher?.height).toBeLessThan(24);
  expect(badge?.y).toBeGreaterThanOrEqual((publisher?.y ?? 0) + (publisher?.height ?? 0));
});

test('a declined install says it won’t be asked about again until a restart', async ({ page }) => {
  await openApp(page, app, { scenario: 'plugins' });
  await openDrivers(page);
  await page.getByTestId('plugins.tab.available').click();
  await page.getByTestId('plugins.row.decline-me.install').click();
  await expect(page.getByTestId('plugins.declined')).toContainText('Installation cancelled.');
  await expect(page.getByTestId('plugins.declined')).toContainText(
    "won't ask about this driver again until it restarts",
  );
});

test("the engine picker's Get more drivers opens the section", async ({ page }) => {
  await openApp(page, app, { scenario: 'plugins' });
  await runFromPalette(page, 'New connection…');
  await expect(page.getByTestId('connections.form.body')).toBeVisible();
  // The link shows with every engine, after "More…" (UI-4a).
  await page.getByTestId('connections.form.engine.more').click();
  await page.getByTestId('connections.form.engine.getMore').click();
  await expect(page.getByTestId('plugins.tabs')).toBeVisible();
  await expect(page.getByTestId('plugins.row.csv-files')).toBeVisible();
});
