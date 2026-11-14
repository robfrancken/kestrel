import { expect, type Page } from '@playwright/test';

import { expectArrowKeysKeepHighlightInView, openApp, test, type MockApp } from './_harness';

// WP 2.1 acceptance criterion 5 in a real browser: Open Anything finds a connection, a table by fuzzy input and a
// saved query, runs their default actions, and `>` switches to the command palette. Screenshots in test-results/.

const PROD_EU = '0191f0a0-0000-7000-8000-000000000001';

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

async function palette(page: Page, text: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+P');
  await expect(page.getByTestId('openAnything.input')).toBeFocused();
  await page.keyboard.type(text);
}

/** The window's selected tab: the tab strip's, not a tab's own Data or Structure switch. */
const activeTab = (page: Page) =>
  page.getByTestId('shell.tabs').locator('[role="tab"][aria-selected="true"]');

test('finds and opens a connection, a table and a saved query; > switches to commands', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });

  await palette(page, 'prod');
  await expect(page.getByTestId(`openAnything.item.connection.${PROD_EU}`)).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('open-anything-connection-light.png') });
  await page.keyboard.press('Enter');
  await answerOpenPrompts(page);
  await expect(page.getByTestId('explorer.header.name')).toHaveText('prod-eu');

  await palette(page, 'ordit');
  const table = page.getByTestId('openAnything.item.object.public.order_items');
  await expect(table).toBeVisible();
  await expect(table.locator('[data-match]')).toHaveText(['ord', 'it']);
  await page.screenshot({ path: testInfo.outputPath('open-anything-light.png') });
  // A table's default action opens its data in the table browser (WP 2.2).
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('tableBrowser.tab')).toBeVisible();
  await expect(activeTab(page)).toContainText('order_items');

  await palette(page, '');
  await expect(page.getByTestId('openAnything.item.recent.public.order_items')).toBeVisible();
  await page.keyboard.press('Escape');

  await palette(page, 'top cust');
  await expect(
    page.getByTestId('openAnything.item.savedQuery.0191f0a0-0000-7000-8000-00000000d001'),
  ).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.screenshot({ path: testInfo.outputPath('open-anything-dark.png') });
  await page.keyboard.press('Escape');

  await palette(page, '>');
  await expect(page.getByTestId('shell.palette.input')).toBeVisible();
  await expect(page.getByTestId('openAnything.input')).toBeHidden();
  expect(errors).toEqual([]);
});

test('keeps the highlighted item in view while the arrow keys move it, wrapping both ways', async ({
  page,
}) => {
  const errors: string[] = [];
  // The huge scenario's bulk schema fills the list: `table_0` matches 50 of its tables.
  await openApp(page, app, { scenario: 'huge', errors });
  await palette(page, 'prod-eu');
  await expect(page.getByTestId(`openAnything.item.connection.${PROD_EU}`)).toBeVisible();
  await page.keyboard.press('Enter');
  await answerOpenPrompts(page);
  await expect(page.getByTestId('explorer.header.name')).toHaveText('prod-eu');

  await palette(page, 'table_0');
  await expect(page.getByTestId('openAnything.item.object.bulk.table_00001')).toBeVisible();
  await expectArrowKeysKeepHighlightInView(page, page.getByTestId('openAnything.list'));
  expect(errors).toEqual([]);
});

/** Answers the connection prompts that opening prod-eu raises (host key, password) from the keyboard. */
async function answerOpenPrompts(page: Page): Promise<void> {
  const header = page.getByTestId('explorer.header.name');
  const hostKey = page.getByTestId('connections.prompt.hostKey.acceptOnce');
  const secret = page.getByTestId('connections.prompt.secret.input');
  for (let answered = 0; answered < 5; answered++) {
    await expect(hostKey.or(secret).or(header).first()).toBeVisible({ timeout: 30_000 });
    if (await hostKey.isVisible()) {
      await hostKey.focus();
      await page.keyboard.press('Enter');
    } else if (await secret.isVisible()) {
      await secret.focus();
      await page.keyboard.type('password');
      await page.keyboard.press('Enter');
    } else break;
  }
}

// Typing fast: keys pressed right after Mod+P, before the lazily loaded palette has mounted, still reach it, and an
// Enter pressed at once opens the best match for the text typed so far, never a row left over from earlier text.
test('keeps the keys typed right after Mod+P on a cold load and opens what they match', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });

  await page.keyboard.press('ControlOrMeta+P');
  await page.keyboard.type('prod-eu');
  await page.keyboard.press('Enter');
  await answerOpenPrompts(page);
  await expect(page.getByTestId('explorer.header.name')).toHaveText('prod-eu');

  await page.keyboard.press('ControlOrMeta+P');
  await page.keyboard.type('order_items');
  await page.keyboard.press('Enter');
  await expect(activeTab(page)).toContainText('order_items');
  expect(errors).toEqual([]);
});

test('Enter acts on the results for the current text, not on rows from earlier text', async ({ page }) => {
  await openApp(page, app);
  await palette(page, 'prod-eu');
  await page.keyboard.press('Enter');
  await answerOpenPrompts(page);
  await expect(page.getByTestId('explorer.header.name')).toHaveText('prod-eu');

  await palette(page, 'order_items');
  await expect(page.getByTestId('openAnything.item.object.public.order_items')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('customers');
  await page.keyboard.press('Enter');
  await expect(activeTab(page)).toContainText('customers');
});
