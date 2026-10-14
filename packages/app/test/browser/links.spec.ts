import { expect, test, type Page } from '@playwright/test';
import { brand } from '@suite/brand';

import { openApp, startMockApp, type MockApp } from './_harness';

// Suite principles §5.2 and F4 task 7: a link from outside the app (here `?link=`, which stands in for an OpenRequest in
// browser mode) shows the confirmation sheet, and only Open runs it; a refused link says why. Light and dark
// screenshots of the sheet and the Timeline tab go to test-results/.

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

const scheme = brand.executableName;

/** A screenshot once the theme has finished switching (its colours transition). */
async function shoot(page: Page, path: string, colorScheme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme });
  await page.waitForTimeout(500);
  await page.screenshot({ path });
}

/** The projects scenario with labs.projects on, then the same page opened with a link. */
async function openWithLink(page: Page, link: string): Promise<void> {
  await openApp(page, app, { scenario: 'projects', settings: { 'labs.projects': true } });
  await page.goto(`${app.url}?scenario=projects&link=${encodeURIComponent(link)}`);
  await expect(page.getByTestId('shell.root')).toBeVisible();
}

test('a link shows the sheet, and Open shows the Timeline filtered to its environment', async ({
  page,
}, testInfo) => {
  await openWithLink(page, `${scheme}://shell/openTimeline?project=shop&env=production`);
  const sheet = page.getByTestId('handoffs.sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('handoffs.sheet.message')).toContainText('shop · Production');
  await expect(page.getByTestId('projects.timeline')).toHaveCount(0);
  await shoot(page, testInfo.outputPath('link-sheet-light.png'), 'light');
  await shoot(page, testInfo.outputPath('link-sheet-dark.png'), 'dark');

  await page.getByTestId('handoffs.sheet.open').click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('projects.timeline')).toBeVisible();
  await expect(page.getByTestId('projects.timeline.filter.environment')).toHaveValue('production');
  await expect(page.getByTestId('projects.timeline.entry.tl_seed_12')).toBeVisible();
  await expect(page.getByTestId('projects.timeline.entry.tl_seed_180')).toHaveCount(0);
  await shoot(page, testInfo.outputPath('timeline-light.png'), 'light');
  await shoot(page, testInfo.outputPath('timeline-dark.png'), 'dark');
});

test('Cancel runs nothing', async ({ page }) => {
  await openWithLink(page, `${scheme}://shell/openTimeline?project=shop`);
  await page.getByTestId('handoffs.sheet.cancel').click();
  await expect(page.getByTestId('handoffs.sheet')).toBeHidden();
  await expect(page.getByTestId('projects.overview')).toHaveCount(0);
});

test('a link to a command off the allowlist is refused and offers only Close', async ({ page }) => {
  await openWithLink(page, `${scheme}://connections/delete?p=e30`);
  await expect(page.getByTestId('handoffs.sheet.message')).toContainText('allowlist');
  await expect(page.getByTestId('handoffs.sheet.open')).toHaveCount(0);
  await page.getByTestId('handoffs.sheet.close').click();
  await expect(page.getByTestId('handoffs.sheet')).toBeHidden();
});
