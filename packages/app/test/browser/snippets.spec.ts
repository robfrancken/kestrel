import { expect, type Page } from '@playwright/test';

import { openApp, runFromPalette, test, type MockApp } from './_harness';
import { openSqlite } from './a11y/screens';

// WP 5.13 (SNIP-1, SNIP-2, PARAM-5) in Chromium against the mock core: a snippet made in the panel completes by its
// prefix in a query tab, with working tab stops; importing the mock's snippet file adds six. Light and dark
// screenshots of the panel and the dialog in test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const editorText = (page: Page) =>
  page
    .locator('[data-testid="query.editor"] .cm-line')
    .evaluateAll((lines) => lines.map((line) => line.textContent ?? '').join('\n'));

test('makes a snippet, completes it in a query with its tab stops, and imports a file', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openSqlite(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await runFromPalette(page, 'Show snippets');
  await expect(page.getByTestId('snippets.panel')).toBeVisible();
  await expect(page.getByTestId('snippets.empty')).toContainText(
    "Type a snippet's prefix in a query to insert it.",
  );
  await expect(page.getByTestId('snippets.panel.search')).toBeFocused();

  await page.getByTestId('snippets.panel.new').click();
  await expect(page.getByTestId('snippets.dialog')).toBeVisible();
  await page.getByTestId('snippets.dialog.name').fill('Select all');
  await page.getByTestId('snippets.dialog.prefix').fill('selall');
  await page.getByTestId('snippets.dialog.description').fill('Every column of a table, limited');
  await page.getByTestId('snippets.dialog.body').fill('SELECT * FROM ${1:table} LIMIT ${2:100}');
  await page.screenshot({ path: testInfo.outputPath('snippets-dialog-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('snippets-dialog-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByTestId('snippets.dialog.save').click();
  await expect(page.getByTestId('snippets.dialog')).toBeHidden();
  await expect(page.getByTestId('snippets.list')).toContainText('selall');

  // Complete it by its prefix, then fill the stops.
  await runFromPalette(page, 'New query tab');
  const editor = page.locator('[data-testid="query.editor"] .cm-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type('selal');
  await expect(page.locator('.cm-tooltip-autocomplete [aria-selected="true"]')).toContainText('selall');
  // CodeMirror ignores Enter for 75 ms after the list changes (interactionDelay), so a fast typist's Enter is a newline.
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.keyboard.type('orders');
  await page.keyboard.press('Tab');
  await page.keyboard.type('5');
  await expect.poll(() => editorText(page)).toBe('SELECT * FROM orders LIMIT 5');

  // Import the mock's file (six snippets, one invalid entry), for every connection.
  await page.getByTestId('snippets.panel.import').click();
  await page.getByTestId('shell.dialog.input').fill('/team/snippets.json');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('snippets.import.dialog')).toContainText('6 snippets found.');
  await page.getByTestId('snippets.import.confirm').click();
  // The fixture's own selall is skipped: the panel's took that prefix. The reason joins the title on one line (UI-14).
  await expect(
    page.getByText('Imported 5 snippets: 1 was skipped: its prefix is taken, or the library is full.'),
  ).toBeVisible();
  await expect(page.locator('[data-testid^="snippets.item."][role="listitem"]')).toHaveCount(6);

  await page.screenshot({ path: testInfo.outputPath('snippets-panel-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('snippets-panel-dark.png') });
  expect(errors).toEqual([]);
});
