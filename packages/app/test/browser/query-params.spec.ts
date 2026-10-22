import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';
import { openConnection, openSqlite, PROD_EU } from './a11y/screens';

// WP 5.13 PR 5 (PARAM-3, PARAM-5) in Chromium against the mock core: the values dialog asks before a run with
// parameters, sends typed values, comes back prefilled, lists the values in a production confirmation, and the
// messages say when the core wrote them in as literals. Light and dark screenshots go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const editor = (page: Page) => page.locator('[data-testid="query.editor"] .cm-content');
const dialog = (page: Page) => page.getByTestId('query.params.dialog');

/** A new query tab with `sql`, run with Mod+Enter. */
async function run(page: Page, sql: string): Promise<void> {
  await runFromPalette(page, 'New query tab');
  await expect(editor(page)).toBeVisible();
  await editor(page).click();
  await page.keyboard.type(sql);
  await page.keyboard.press('ControlOrMeta+Enter');
}

test('asks for the values, runs with them, and asks again prefilled', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openSqlite(page);
  await run(page, 'SELECT :name AS a, ? AS b');

  await expect(dialog(page)).toBeVisible();
  await expect(page.getByTestId('query.params.value.name')).toBeFocused();
  await page.keyboard.type("Ada's");
  await page.getByTestId('query.params.value.1').fill('42');
  await page.screenshot({ path: testInfo.outputPath('params-light.png') });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByTestId('query.results.tab.messages')).toBeVisible();

  // The next run asks again, prefilled; Enter in a value runs.
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByTestId('query.params.value.name')).toHaveValue("Ada's");
  await expect(page.getByTestId('query.params.value.1')).toHaveValue('42');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('params-dark.png') });
  await page.getByTestId('query.params.value.1').press('Enter');
  await expect(dialog(page)).toBeHidden();

  // A value that isn't a number stops Run, and says why.
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.getByTestId('query.params.type.1').selectOption('number');
  await page.getByTestId('query.params.value.1').fill('forty-two');
  await expect(page.getByTestId('query.params.error.1')).toBeVisible();
  await expect(page.getByTestId('query.params.value.1')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('query.params.run')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('a production confirmation lists the values, with a secret-looking one masked', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openConnection(page, 'prod-eu', PROD_EU);
  await run(page, 'DELETE FROM orders WHERE id = :id AND token = :api_token');
  await page.getByTestId('query.params.value.id').fill('7');
  await page.getByTestId('query.params.value.api_token').fill('s3cret-value');
  await page.getByTestId('query.params.run').click();
  const values = page.getByTestId('safety.confirm.params');
  await expect(values).toBeVisible();
  await expect(values).toContainText('id 7');
  await expect(values).not.toContainText('s3cret-value');
  await page.getByTestId('safety.confirm.cancel').click();
  await expect(page.getByTestId('safety.confirm.dialog')).toBeHidden();
  expect(errors).toEqual([]);
});

test('the messages say when the values were written into the SQL', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openSqlite(page);
  // Run all (Mod+Shift+Enter): the statement at the cursor starts after its leading comment, the mock's steering.
  await runFromPalette(page, 'New query tab');
  await editor(page).click();
  await page.keyboard.type('-- mock:inline-params');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await page.keyboard.type('SELECT :a AS a');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await page.getByTestId('query.params.value.a').fill('1');
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.getByTestId('query.results.tab.messages').click();
  await expect(page.getByTestId('query.messages.paramsInlined.0')).toBeVisible();
  expect(errors).toEqual([]);
});

test('settings turn a parameter style off', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await runFromPalette(page, 'Open settings');
  await page.getByTestId('settings.sections.queryParams').click();
  const questionMark = page.getByTestId('query.settings.parameterStyles.questionMark');
  await expect(questionMark).toHaveAttribute('aria-checked', 'true');
  await questionMark.click();
  await expect(questionMark).toHaveAttribute('aria-checked', 'false');
  expect(errors).toEqual([]);
});
