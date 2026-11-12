import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';
import { openConnection, openSqlite } from './a11y/screens';

// WP 5.17 PR 7 (plan §3.7; AI-5 to AI-9) on the mock's `ai` scenario: ⌘L opens the Ask box, the context shows before
// the first send, the answer shows in the editor as a suggestion, Accept inserts it and runs nothing, Reject and Retry;
// Explain with AI answers in three sections in the side panel; Fix with AI proposes a diff over the failed statement;
// the buttons are hidden while AI is off, and a connection not shared with AI says why with Open Settings → AI. Light
// and dark screenshots go to test-results/. The axe screen is in a11y/screens.ts.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const editor = (page: Page) => page.locator('[data-testid="query.editor"] .cm-content');
const suggestion = (page: Page) => page.getByTestId('sql-editor.suggestion');

/** A new query tab with `sql` typed in, the cursor at its end. */
async function newQuery(page: Page, sql = ''): Promise<void> {
  await runFromPalette(page, 'New query tab');
  await expect(editor(page)).toBeVisible();
  await editor(page).click();
  if (sql !== '') await page.keyboard.type(sql);
}

/** ⌘L, a prompt and Enter; Send in the context dialog when it shows first. */
async function ask(page: Page, prompt: string, review: boolean): Promise<void> {
  await page.keyboard.press('ControlOrMeta+L');
  await expect(page.getByTestId('aiAssistant.ask.prompt')).toBeFocused();
  await page.keyboard.type(prompt);
  await page.keyboard.press('Enter');
  if (review) {
    await expect(page.getByTestId('aiAssistant.context.dialog')).toBeVisible();
    await page.getByTestId('aiAssistant.context.send').click();
  }
  await expect(suggestion(page)).toBeVisible();
}

test('Ask by keyboard alone: ⌘L, type, Enter, the context, Tab accepts, and nothing runs', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { scenario: 'ai', errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openSqlite(page);
  await newQuery(page, 'SELECT 1;\n');

  await page.keyboard.press('ControlOrMeta+L');
  const box = page.getByTestId('aiAssistant.ask');
  await expect(box).toBeVisible();
  await expect(page.getByTestId('aiAssistant.ask.prompt')).toBeFocused();
  await page.keyboard.type('customers with two orders or more');
  await page.screenshot({ path: testInfo.outputPath('ai-ask-light.png') });
  await page.keyboard.press('Enter');

  // The first send for this connection and host shows what is sent.
  const dialog = page.getByTestId('aiAssistant.context.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('aiAssistant.context.where')).toContainText('api.anthropic.com');
  await expect(page.getByTestId('aiAssistant.context.user')).toContainText(
    'customers with two orders or more',
  );
  await expect(page.getByTestId('aiAssistant.context.part.schema')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('ai-context-light.png') });
  await page.getByTestId('aiAssistant.context.send').focus();
  await page.keyboard.press('Enter');

  await expect(suggestion(page)).toBeVisible();
  await expect(suggestion(page)).toContainText('HAVING count(o.id) >= 2;');
  await expect(box).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('ai-suggestion-light.png') });
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(suggestion(page)).toHaveCount(0);
  await expect(editor(page)).toContainText('HAVING count(o.id) >= 2;');
  // Accept only inserts: no run, so Messages is still empty.
  await expect(page.getByTestId('query.messages.empty')).toBeVisible();
  expect(errors).toEqual([]);
});

test('Reject leaves the text; Retry asks again; Cancel closes the box; the chip shows the context', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'ai' });
  await openSqlite(page);
  await newQuery(page, 'SELECT 1;');
  await ask(page, 'first', true);
  await page.getByTestId('sql-editor.suggestion.reject').click();
  await expect(suggestion(page)).toHaveCount(0);
  await expect(editor(page)).toHaveText('SELECT 1;');

  // Reviewed once for this connection and host: no dialog now.
  await editor(page).click();
  await ask(page, 'second', false);
  await page.getByTestId('sql-editor.suggestion.retry').click();
  await expect(suggestion(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(suggestion(page)).toHaveCount(0);

  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+L');
  await page.keyboard.type('what is sent?');
  await page.getByTestId('aiAssistant.ask.context').click();
  await expect(page.getByTestId('aiAssistant.context.dialog')).toHaveAttribute('data-mode', 'view');
  await expect(page.getByTestId('aiAssistant.context.user')).toContainText('what is sent?');
  await page.getByTestId('aiAssistant.context.close').click();
  await page.getByTestId('aiAssistant.ask.cancel').click();
  await expect(page.getByTestId('aiAssistant.ask')).toHaveCount(0);
  await expect(editor(page)).toHaveText('SELECT 1;');
});

test('rows from a result always show the context first, with their count', async ({ page }) => {
  await openApp(page, app, { scenario: 'ai' });
  await openSqlite(page);
  await newQuery(page, 'SELECT * FROM orders;');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  const result = page.locator('[data-testid^="query.result."]').first();
  await expect(result.getByTestId('grid.root')).toBeVisible();
  await result.getByRole('button', { name: 'Ask about these rows' }).click();
  await expect(page.getByTestId('aiAssistant.ask.rowsBadge')).toHaveText('With 10 rows of the result');
  await page.getByTestId('aiAssistant.ask.rows').fill('3');
  await page.getByTestId('aiAssistant.ask.prompt').fill('what do these show?');
  await page.getByTestId('aiAssistant.ask.send').click();
  await expect(page.getByTestId('aiAssistant.context.part.rows')).toContainText('3 items');
  await page.getByTestId('aiAssistant.context.cancel').click();
  await expect(page.getByTestId('aiAssistant.context.dialog')).toHaveCount(0);
});

test('Explain with AI answers in three sections in the side panel', async ({ page }, testInfo) => {
  await openApp(page, app, { scenario: 'ai' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await openSqlite(page);
  await newQuery(page, 'SELECT * FROM orders WHERE status = 1;');
  await page.getByTestId('query.header.more').click();
  await page.getByTestId('query.toolbar.explainAi').click();
  await page.getByTestId('aiAssistant.context.send').click();
  await expect(page.getByTestId('aiAssistant.panel.section.2.title')).toHaveText('Risks');
  await expect(page.getByTestId('aiAssistant.panel.section.0.title')).toHaveText('What it does');
  await expect(page.getByTestId('aiAssistant.panel.section.1.title')).toHaveText('Performance');
  await page.screenshot({ path: testInfo.outputPath('ai-explain-dark.png') });
  await page.getByTestId('aiAssistant.panel.context').click();
  await expect(page.getByTestId('aiAssistant.context.dialog')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('ai-context-dark.png') });
  await page.getByTestId('aiAssistant.context.close').click();

  await editor(page).click();
  await ask(page, 'dark', false);
  await page.screenshot({ path: testInfo.outputPath('ai-suggestion-dark.png') });
  await page.keyboard.press('Escape');
});

test('Fix with AI proposes a diff over the failed statement, and knows when it changed', async ({ page }) => {
  await openApp(page, app, { scenario: 'ai' });
  await openSqlite(page);
  await newQuery(page, 'SELECT nope FROM missing_table;');
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  const fix = page.getByTestId('query.messages.fixAi.0');
  await expect(fix).toBeVisible();
  await fix.click();
  await page.getByTestId('aiAssistant.context.send').click();
  await expect(suggestion(page)).toContainText('SELECT * FROM orders;');
  await expect(page.locator('.cm-ai-deleted').filter({ hasText: 'missing_table' })).toBeVisible();
  await page.getByTestId('sql-editor.suggestion.accept').click();
  await expect(editor(page)).toContainText('SELECT * FROM orders;');

  await page.getByTestId('query.messages.fixAi.0').click();
  await expect(page.getByText('The statement changed since it failed.')).toBeVisible();
});

test('hidden while AI is off; a connection not shared with AI says why', async ({ page }) => {
  await openApp(page, app, { scenario: 'default' });
  await openSqlite(page);
  await newQuery(page, 'SELECT 1;');
  await expect(page.getByTestId('query.toolbar.run')).toBeVisible();
  // The AI actions would sit in the query's ··· menu (UI-4b).
  await page.getByTestId('query.header.more').click();
  await expect(page.getByTestId('query.toolbar.format')).toBeVisible();
  await expect(page.getByTestId('query.toolbar.askAi')).toHaveCount(0);
  await expect(page.getByTestId('query.toolbar.explainAi')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+L');
  await expect(page.getByTestId('aiAssistant.ask')).toHaveCount(0);

  await openApp(page, app, { scenario: 'ai' });
  await openConnection(page, 'dev-maria', '0191f0a0-0000-7000-8000-000000000003');
  await newQuery(page);
  await page.getByTestId('query.header.more').click();
  await page.getByTestId('query.toolbar.askAi').click();
  await page.getByTestId('aiAssistant.ask.prompt').fill('anything');
  await page.getByTestId('aiAssistant.ask.send').click();
  await expect(page.getByTestId('aiAssistant.blocked.reason')).toContainText("isn't shared with AI");
  await page.getByTestId('aiAssistant.blocked.openSettings').click();
  await expect(page.getByTestId('ai-settings.section')).toBeVisible();
});
