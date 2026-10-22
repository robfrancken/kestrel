import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';
import { openConnection, PROD_EU } from './a11y/screens';

// WP 5.10 (Server activity) in Chromium against the mock core, plan Task 7.5: the palette opens the tab on prod-eu,
// whose session 4102 waits for 4101's open transaction; ending 4101 asks for the typed connection name and the row goes;
// the Locks and Server views. Light and dark screenshots of each view go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const row = (page: Page, id: string) =>
  page.locator(`[data-testid="serverActivity.sessions.row"][data-process-id="${id}"]`);

test('shows the blocking chain, ends the blocker after the typed name, and shows locks and the server', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openConnection(page, 'prod-eu', PROD_EU);
  await runFromPalette(page, 'Server activity');

  await expect(row(page, '4101')).toHaveAttribute('aria-level', '1');
  await expect(row(page, '4102')).toHaveAttribute('aria-level', '2');
  await expect(row(page, '4101')).toContainText('long-running');
  await row(page, '4101').click();
  await expect(page.getByTestId('serverActivity.detail.query')).toContainText(
    "UPDATE orders SET status = 'paid'",
  );
  await page.screenshot({ path: testInfo.outputPath('server-activity-sessions-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('server-activity-sessions-dark.png') });

  // Ending a session on production: the dialog names it, and only the typed name confirms.
  await page.getByTestId('serverActivity.detail.endSession').click();
  await expect(page.getByTestId('safety.confirm.processSession')).toHaveText(
    'Session 4101 · shop_app · shop',
  );
  const confirm = page.getByTestId('safety.confirm.confirm');
  await expect(confirm).toHaveText('End session');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('safety.confirm.typedName').fill('prod-eu');
  await confirm.click();
  await expect(row(page, '4101')).toHaveCount(0);
  await expect(row(page, '4102')).toHaveAttribute('aria-level', '1');

  await page.getByTestId('serverActivity.view.locks').click();
  await expect(page.getByTestId('serverActivity.locks.list')).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: testInfo.outputPath('server-activity-locks-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('server-activity-locks-dark.png') });

  await page.getByTestId('serverActivity.view.server').click();
  await expect(page.getByTestId('serverActivity.server.version')).toContainText('PostgreSQL');
  await expect(page.getByTestId('serverActivity.variables.row').first()).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: testInfo.outputPath('server-activity-server-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('server-activity-server-dark.png') });

  expect(errors).toEqual([]);
});

test('auto-refresh is off by default and keeps the choice on the tab', async ({ page }) => {
  await openApp(page, app);
  await openConnection(page, 'prod-eu', PROD_EU);
  await runFromPalette(page, 'Server activity');
  const interval = page.getByTestId('serverActivity.toolbar.interval');
  await expect(interval).toHaveValue('0');
  await interval.selectOption('2');
  await page.getByTestId('serverActivity.view.locks').click();
  await page.getByTestId('serverActivity.view.sessions').click();
  await expect(interval).toHaveValue('2');
});
