import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// WP 13.19d (capture and snapshot design §10.1, §16.5 item 3): a branch site's Snapshots tab on the mock. feature-x
// lists its database's snapshots newest first, the seeded one among them; a restore waits until the site is stopped,
// shows the core's plan into the branch's own database, and applies it; Remove shows its plan, then the list follows.
// A main site has no Snapshots tab. Keyboard-only, axe, and screenshots in Graphite and Graphite Light to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const FEATURE_X = '0191f0a0-0000-7000-8000-00000000e004';
const SEEDED = '0191f0a0-0000-7000-8000-00000000f001';
const BEFORE = '0191f0a0-0000-7000-8000-00000000f002';

async function openFeatureX(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP_PROJECT}`).click();
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${FEATURE_X}`).click();
  await page.getByTestId('sites.tabs.snapshots').click();
  await expect(page.getByTestId(`sites.snapshots.${SEEDED}`)).toBeVisible();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('lists the branch database’s snapshots, and restores the seeded one into it once the site is stopped', async ({
  page,
}) => {
  await openFeatureX(page);
  await expect(page.getByTestId(`sites.snapshots.${BEFORE}`)).toContainText('Before the refunds migration');
  await expect(page.getByTestId(`sites.snapshots.${SEEDED}`)).toContainText('After seeding');
  const restore = page.getByTestId(`sites.snapshots.${SEEDED}.restore`);
  await expect(restore).toBeDisabled();
  await expect(page.getByTestId('sites.snapshots.stopFirst')).toBeVisible();

  await page.getByTestId('sites.header.stop').click();
  await expect(restore).toBeEnabled();
  await restore.click();
  await expect(page.getByTestId('sites.snapshots.dialog.target')).toContainText('shop_feature_x');
  await expect(page.getByTestId('sites.snapshots.dialog.step.0')).toContainText('shop_feature_x');
  await page.getByTestId('sites.snapshots.dialog.confirm').click();
  await expect(page.getByTestId('sites.snapshots.dialog')).toBeHidden();
});

test('removes a snapshot after its plan', async ({ page }) => {
  await openFeatureX(page);
  await page.getByTestId(`sites.snapshots.${BEFORE}.remove`).click();
  await expect(page.getByTestId('sites.snapshots.dialog')).toBeVisible();
  await page.getByTestId('sites.snapshots.dialog.confirm').click();
  await expect(page.getByTestId(`sites.snapshots.${BEFORE}`)).toHaveCount(0);
  await expect(page.getByTestId(`sites.snapshots.${SEEDED}`)).toBeVisible();
});

test('is a branch site’s tab only', async ({ page }) => {
  await openFeatureX(page);
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await expect(page.getByTestId('sites.tabs.overview')).toBeVisible();
  await expect(page.getByTestId('sites.tabs.snapshots')).toHaveCount(0);
});

test('works from the keyboard alone', async ({ page }) => {
  await openFeatureX(page);
  await page.getByTestId(`sites.snapshots.${BEFORE}.remove`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.snapshots.dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.snapshots.dialog')).toBeHidden();
  await page.getByTestId(`sites.snapshots.${BEFORE}.remove`).focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('sites.snapshots.dialog.confirm').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`sites.snapshots.${BEFORE}`)).toHaveCount(0);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openFeatureX(page, { 'appearance.theme': kind, [pick]: theme });
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-snapshots-${theme}.png`) });
    await page.getByTestId('sites.header.stop').click();
    await page.getByTestId(`sites.snapshots.${SEEDED}.restore`).click();
    await expect(page.getByTestId('sites.snapshots.dialog')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-snapshots-restore-${theme}.png`) });
  });
}
