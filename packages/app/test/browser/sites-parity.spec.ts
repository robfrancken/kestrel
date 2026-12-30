import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { brand } from '@suite/brand';

import { chooseProject, type MockApp, openApp, test } from './_harness';
import { siteMenu } from './_harness/sites';

// WP 13.21b (local sites Phase 3 plan §3.5, workflow 12, PR 17): the parity view on the mock. A
// sites.compareEnvironment link for shop's production opens it, and it reads nothing until Compare is pressed; then
// the two keys missing on the server are marked, the PHP minor difference shows, and no value is ever on screen (the
// mock carries none). Staging has no linked server: its plain message shows. Keyboard-only, axe, and screenshots in
// Graphite and Graphite Light to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const STATES = ['set', 'empty', 'missing', 'not read'];

async function openShop(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings });
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await expect(page.getByTestId('sites.header')).toBeVisible();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('a link for shop’s production opens the view, which compares only on the press', async ({ page }) => {
  await openApp(page, app, { scenario: 'sites' });
  const link = `${brand.executableName}://sites/compareEnvironment?project=shop&env=production`;
  await page.goto(`${app.url}?scenario=sites&link=${encodeURIComponent(link)}`);
  await page.getByTestId('handoffs.sheet.open').click();
  const view = page.getByTestId('sites.parity.view');
  await expect(view).toBeVisible();
  await expect(page.getByTestId('sites.parity.environment')).toHaveValue('production');
  await expect(page.getByTestId('sites.parity.php')).toHaveCount(0);

  await page.getByTestId('sites.parity.refresh').click();

  await expect(page.getByTestId('sites.parity.php')).toContainText('a minor version apart');
  for (const key of ['STRIPE_KEY', 'STRIPE_SECRET'])
    await expect(page.getByTestId(`sites.parity.env.${key}`)).toHaveAttribute('data-changed', 'true');
  await expect(page.getByTestId('sites.parity.env.APP_NAME')).toHaveAttribute('data-changed', 'false');
  // A changed key shows each side's state, never its value.
  const sides = await view.locator('[data-changed="true"] [data-slot="parity-side"]').allTextContents();
  expect(sides.length).toBeGreaterThan(0);
  expect(
    sides.map((side) => side.trim().replace(/^(here|there) /, '')).every((state) => STATES.includes(state)),
  ).toBe(true);
});

test('staging has no linked server: its plain message shows', async ({ page }) => {
  await openShop(page);
  await siteMenu(page, 'compare');
  await page.getByTestId('sites.parity.environment').selectOption('staging');
  await page.getByTestId('sites.parity.refresh').click();
  await expect(page.getByTestId('sites.parity.problem')).toContainText(
    'No server is linked to this environment.',
  );
});

test('works from the keyboard alone', async ({ page }) => {
  await openShop(page);
  await siteMenu(page, 'compare');
  await expect(page.getByTestId('sites.parity.view')).toBeVisible();
  await page.getByTestId('sites.parity.refresh').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.parity.php')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.parity.view')).toBeHidden();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openShop(page, { 'appearance.theme': kind, [pick]: theme });
    await siteMenu(page, 'compare');
    await page.getByTestId('sites.parity.refresh').click();
    await expect(page.getByTestId('sites.parity.php')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-parity-${theme}.png`) });
  });
}
