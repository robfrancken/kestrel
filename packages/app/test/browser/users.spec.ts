import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';
import { openConnection, PROD_EU } from './a11y/screens';

// WP 5.11 (Users & roles) in Chromium against the mock core, plan PR 5: the palette opens the tab on prod-eu, which marks
// the connection's own account; an attribute edit and a new password are staged on shop_app; the review shows the
// password as <password>; Apply asks for the typed connection name and empties the tray. The password then appears
// nowhere: not in the page, the browser's storage, the console or the console log. Light and dark screenshots of the
// attributes, the privileges matrix and the review go to test-results/.

const PASSWORD = 'Corr3ct-horse-battery-staple';

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const account = (page: Page, name: string) =>
  page.locator(`[data-testid="users.list.row"][data-principal='${JSON.stringify([name, null])}']`);

async function screenshots(page: Page, outputPath: (name: string) => string, name: string): Promise<void> {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.screenshot({ path: outputPath(`${name}-light.png`) });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: outputPath(`${name}-dark.png`) });
}

test('stages an attribute and a password, reviews them masked, and applies after the typed name', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  const logged: string[] = [];
  page.on('console', (message) => logged.push(message.text()));
  await openApp(page, app, { errors });
  await openConnection(page, 'prod-eu', PROD_EU);
  await runFromPalette(page, 'Users & roles');

  await expect(account(page, 'shop_ro')).toContainText('· you');
  await account(page, 'shop_app').click();
  await page.locator('[data-testid="users.attributes.field"][data-key="createdb"]').click();
  await page.getByTestId('users.attributes.setPassword').click();
  await page.getByTestId('users.password.value').fill(PASSWORD);
  await page.getByTestId('users.password.confirm').fill(PASSWORD);
  await page.getByTestId('users.password.save').click();
  await expect(page.getByTestId('users.changes.row')).toHaveCount(2);
  await expect(account(page, 'shop_app')).toContainText('Changed');
  await screenshots(page, testInfo.outputPath.bind(testInfo), 'users-attributes');

  await page.getByTestId('users.detail.privileges').click();
  await expect(page.getByTestId('users.matrix.cell').first()).toBeVisible();
  await screenshots(page, testInfo.outputPath.bind(testInfo), 'users-privileges');

  await page.getByTestId('users.toolbar.review').click();
  const statements = page.getByTestId('users.review.statements');
  await expect(statements).toContainText('CREATEDB');
  await expect(statements).toContainText('PASSWORD <password>');
  await screenshots(page, testInfo.outputPath.bind(testInfo), 'users-review');

  await page.getByTestId('users.review.apply').click();
  const confirm = page.getByTestId('safety.confirm.confirm');
  await expect(confirm).toHaveText('Apply 2 statements');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('safety.confirm.typedName').fill('prod-eu');
  await confirm.click();
  await expect(page.getByTestId('users.changes.tray')).toHaveCount(0);
  await expect(page.getByTestId('users.review.dialog')).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+Shift+L');
  await expect(page.getByTestId('console-log.entry').first()).toBeVisible();
  const seen = await page.evaluate(() => ({
    html: document.documentElement.outerHTML,
    local: JSON.stringify({ ...localStorage }),
    session: JSON.stringify({ ...sessionStorage }),
  }));
  for (const text of [seen.html, seen.local, seen.session, ...logged]) expect(text).not.toContain(PASSWORD);
  expect(errors).toEqual([]);
});
