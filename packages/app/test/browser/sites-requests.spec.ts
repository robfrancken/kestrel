import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, type MockApp, openApp, test } from './_harness';
import { siteTab } from './_harness/sites';

// WP 13.20e (capture and snapshot design §8.4): shop's Requests tab on the mock. The list hides assets until asked,
// filters by status; a request shows whole, its HTML answer as source text, never rendered; recording the app side
// waits for the press and its explanation, then a request shows its queries through the lens, its exception with the
// note that report()-ed ones aren't recorded, and its mail's HTML as source. Keyboard-only, axe, and screenshots in
// Graphite and Graphite Light to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const row = (page: Page, path: string) =>
  page.locator(`[data-testid^="sites.requests.row."][data-path="${path}"]`);

async function openRequests(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'sites', settings });
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await siteTab(page, 'requests');
  await expect(page.getByTestId('sites.requests.list')).toBeVisible();
  await expect(row(page, '/orders?page=2')).toBeVisible();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('hides assets until asked, filters by status, and shows an HTML answer as its source', async ({
  page,
}) => {
  await openRequests(page);
  await expect(row(page, '/favicon.ico')).toHaveCount(0);
  await page.getByTestId('sites.requests.filter.assets').click();
  await expect(row(page, '/favicon.ico')).toBeVisible();
  await page.getByTestId('sites.requests.filter.assets').click();
  await page.getByTestId('sites.requests.filter.status').selectOption('error');
  await expect(row(page, '/refunds')).toBeVisible();
  await expect(row(page, '/orders?page=2')).toHaveCount(0);
  await page.getByTestId('sites.requests.filter.status').selectOption('all');

  await row(page, '/').click();
  await page.getByTestId('sites.requests.detail.tab.response').click();
  const body = page.getByTestId('sites.requests.response.body');
  await expect(body).toContainText('<');
  await expect(body.locator('*')).toHaveCount(0);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId('sites.requests.copyCurl').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^curl -X GET '/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).not.toContain('[redacted]');
});

test('records the app side only after the press, then shows queries, the exception note and mail as source', async ({
  page,
}) => {
  await openRequests(page);
  await expect(page.getByTestId('sites.requests.mode')).toHaveText('Recording requests');
  await page.getByTestId('sites.requests.recordApp').click();
  await expect(page.getByTestId('sites.requests.recordApp.dialog')).toContainText(
    'Nothing in the project changes',
  );
  await page.getByTestId('sites.requests.recordApp.confirm').click();
  await expect(page.getByTestId('sites.requests.modeFull')).toBeVisible();

  await row(page, '/refunds').first().click();
  await page.getByTestId('sites.requests.detail.tab.queries').click();
  await expect(page.getByTestId('sites.requests.queries.summary')).toContainText(/quer/);
  await page.getByTestId('sites.requests.detail.tab.exceptions').click();
  await expect(page.getByTestId('sites.requests.exceptions.note')).toContainText('report()');
  await page.getByTestId('sites.requests.detail.tab.mail').click();
  const html = page.getByTestId('sites.requests.mail.0.html');
  await expect(html).toContainText('<p>Hi Ana');
  await expect(html.locator('*')).toHaveCount(0);

  await page.getByTestId('sites.requests.stopApp').click();
  await expect(page.getByTestId('sites.requests.mode')).toHaveText('Recording requests');
});

// Hunt 7 S3: at the size the app opens in, the detail was squeezed beside the list into 215 px, its header values
// wrapping every few letters and its last tabs out of sight.
test('gives a request’s detail the width of the tab at the default window size', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await openRequests(page);
  await row(page, '/orders?page=2').click();
  const detail = page.getByTestId('sites.requests.detail');
  await expect(detail).toBeVisible();
  const list = await page.getByTestId('sites.requests.list').boundingBox();
  const box = await detail.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(560);
  expect(box!.width).toBeGreaterThanOrEqual(list!.width - 16);
  for (const tab of ['request', 'response', 'jobs']) {
    const shown = await page.getByTestId(`sites.requests.detail.tab.${tab}`).boundingBox();
    expect(shown!.x + shown!.width).toBeLessThanOrEqual(box!.x + box!.width);
  }
  // Wide enough, the list and the detail sit side by side again.
  await page.setViewportSize({ width: 1700, height: 900 });
  await expect
    .poll(async () => (await detail.boundingBox())!.x)
    .toBeGreaterThan((await page.getByTestId('sites.requests.list').boundingBox())!.x + 300);
});

test('works from the keyboard alone', async ({ page }) => {
  await openRequests(page);
  await row(page, '/orders?page=2').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.requests.detail')).toBeVisible();
  await page.getByTestId('sites.requests.filter.text').focus();
  await page.keyboard.type('refunds');
  await expect(row(page, '/orders?page=2')).toHaveCount(0);
  await expect(row(page, '/refunds')).toBeVisible();
  await page.getByTestId('sites.requests.recordApp').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.requests.recordApp.dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.requests.recordApp.dialog')).toBeHidden();
  await expect(page.getByTestId('sites.requests.mode')).toHaveText('Recording requests');
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openRequests(page, { 'appearance.theme': kind, [pick]: theme });
    await row(page, '/orders?page=2').click();
    await expect(page.getByTestId('sites.requests.detail')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-requests-${theme}.png`) });
  });
}
