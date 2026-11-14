import { expect, type Locator } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { openSqlite, openTable, runQuery, SCREENS } from './a11y/screens';
import { showLanguage } from './pseudo-language';

// WP 5.22 §3.7: under ar-XB the layout mirrors. html reads right to left, the rail, the tabs and the status bar swap
// sides, and no screen scrolls sideways. Each screen's screenshot is attached for the right-to-left follow-ups; no
// right-to-left language ships until they are fixed (plan Q8).

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

async function box(locator: Locator): Promise<{ x: number; width: number }> {
  const found = await locator.boundingBox();
  if (!found) throw new Error('The element is not laid out');
  return found;
}

test('html, the rail, the tabs and the status bar mirror', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app);
  await openSqlite(page);
  await openTable(page, 'customers');
  await runQuery(page, 'select 1');
  await showLanguage(page, 'ar-XB');

  const html = page.locator('html');
  await expect(html).toHaveAttribute('dir', 'rtl');
  await expect(html).toHaveAttribute('lang', 'ar-XB');

  const rail = await box(page.getByTestId('shell.switcher'));
  const main = await box(page.locator('main'));
  expect(rail.x, 'the applet rail is right of the main area').toBeGreaterThanOrEqual(main.x + main.width);

  const tabs = page.getByTestId('shell.tabs').locator('[role="tab"]');
  await expect(tabs).toHaveCount(2);
  const [first, second] = [await box(tabs.nth(0)), await box(tabs.nth(1))];
  expect(first.x, 'the first editor tab is right of the second').toBeGreaterThan(second.x);

  const bar = await box(page.getByTestId('shell.statusbar'));
  const item = await box(page.locator('[data-testid^="shell.statusbar."]').first());
  expect(item.x + item.width / 2, "the status bar's first item is in its right half").toBeGreaterThan(
    bar.x + bar.width / 2,
  );
});

for (const screen of SCREENS) {
  test(`rtl: ${screen.name}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openApp(page, app, { scenario: screen.scenario, settings: screen.settings });
    await screen.open(page);
    await showLanguage(page, 'ar-XB');
    await testInfo.attach(`${screen.name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
    const { scrollWidth, innerWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(innerWidth);
  });
}
