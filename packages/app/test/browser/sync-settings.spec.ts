import { expect, type Page } from '@playwright/test';

import { type MockApp, openApp, runFromPalette, test } from './_harness';
import { openSqlite } from './a11y/screens';

// WP 5.20 PR 8 (plan §3.9; SYNC-9) on the mock: Settings → Sync. Off, it offers a folder or a git repository (browser
// mode has no folder dialog, so the path is typed in the shell's prompt); on, it shows the target with what the
// transport may do, the scopes, the secrets mode and a write-only passphrase, the status with Sync now and Turn off,
// and the review list. The status bar item counts the review items and opens the section. Light and dark screenshots
// go to test-results/; the axe screen is in a11y/screens.ts.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const MOCK_PASSPHRASE = 'correct horse battery staple';

async function openSync(page: Page): Promise<void> {
  await runFromPalette(page, 'Open settings');
  await page.getByTestId('settings.sections.sync').click();
  await expect(page.getByTestId('sync.section')).toBeVisible();
}

/**
 * Answers the shell's prompt (browser mode's stand-in for the folder dialog) with `text`. The next prompt may open at
 * once, so it waits for the field to go or to come back empty.
 */
async function answerPrompt(page: Page, text: string): Promise<void> {
  const input = page.getByTestId('shell.dialog.input');
  await expect(input).toBeVisible();
  await input.fill(text);
  await page.getByTestId('shell.dialog.confirm').click();
  await expect.poll(async () => !(await input.isVisible()) || (await input.inputValue()) === '').toBe(true);
}

test('choosing a folder turns sync on, with what a folder target does', async ({ page }) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openSync(page);
  await expect(page.getByTestId('sync.state')).toContainText('Off');
  await page.getByTestId('sync.chooseFolder').click();
  await answerPrompt(page, '/Users/dev/Dropbox/Sync');
  await expect(page.getByTestId('sync.target.path')).toHaveText('/Users/dev/Dropbox/Sync');
  await expect(page.getByTestId('sync.target.sentence')).toContainText(
    'only reads and writes files in this folder',
  );
  for (const scope of ['connections', 'savedQueries', 'snippets', 'settings'])
    await expect(page.getByTestId(`sync.scope.${scope}`)).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('sync.secrets.exclude')).toHaveAttribute('data-state', 'checked');
  expect(errors).toEqual([]);
});

test('choosing a repository shows the git sentence with its host', async ({ page }) => {
  await openApp(page, app);
  await openSync(page);
  await page.getByTestId('sync.chooseRepo').click();
  await answerPrompt(page, '/Users/dev/Code/settings-repo');
  await expect(page.getByTestId('sync.target.sentence')).toContainText('git connects to github.com itself');
  await expect(page.getByTestId('sync.target.sentence')).toContainText(
    "can't check or block git's connections",
  );
});

test('the scope checkboxes save', async ({ page }) => {
  await openApp(page, app, { scenario: 'sync' });
  await openSync(page);
  const snippets = page.getByTestId('sync.scope.snippets');
  await snippets.click();
  await expect(snippets).toHaveAttribute('data-state', 'unchecked');
  await page.keyboard.press('Escape');
  await openSync(page);
  await expect(page.getByTestId('sync.scope.snippets')).toHaveAttribute('data-state', 'unchecked');
  await expect(page.getByTestId('sync.scope.connections')).toHaveAttribute('data-state', 'checked');
});

test('the passphrase field is never filled in; a wrong one shows the error, the right one "Saved on this computer"', async ({
  page,
}) => {
  await openApp(page, app, { scenario: 'sync' });
  await openSync(page);
  await expect(page.getByTestId('sync.passphrase.saved')).toHaveText('Saved on this computer');
  const field = page.getByTestId('sync.passphrase.input');
  await expect(field).toHaveValue('');
  await page.getByTestId('sync.passphrase.forget').click();
  // Forget asks first (UI clarity, pass 2).
  await expect(page.getByTestId('shell.dialog')).toContainText('Forget the passphrase on this computer?');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('sync.state')).toContainText('Needs the passphrase');
  await field.fill('not the right passphrase');
  await page.getByTestId('sync.passphrase.save').click();
  await expect(page.getByTestId('sync.passphrase.error')).toContainText("doesn't open the sync folder");
  await field.fill(MOCK_PASSPHRASE);
  await page.getByTestId('sync.passphrase.save').click();
  await expect(page.getByTestId('sync.passphrase.saved')).toHaveText('Saved on this computer');
  await expect(field).toHaveValue('');
  await expect(page.getByTestId('sync.passphrase.error')).toHaveCount(0);
});

test('Change passphrase asks twice, and refuses two that differ', async ({ page }) => {
  await openApp(page, app, { scenario: 'sync' });
  await openSync(page);
  await page.getByTestId('sync.passphrase.change').click();
  await answerPrompt(page, 'a brand new passphrase');
  await answerPrompt(page, 'a different passphrase');
  await expect(page.getByTestId('sync.passphrase.error')).toContainText("didn't match");
  await page.getByTestId('sync.passphrase.change').click();
  await answerPrompt(page, 'a brand new passphrase');
  await answerPrompt(page, 'a brand new passphrase');
  await expect(page.getByTestId('sync.passphrase.error')).toHaveCount(0);
  await expect(page.getByTestId('sync.passphrase.saved')).toHaveText('Saved on this computer');
});

test('Sync now runs and ends idle; Turn off sync asks first', async ({ page }) => {
  await openApp(page, app, { scenario: 'sync' });
  await openSync(page);
  await page.getByTestId('sync.now').click();
  await expect(page.getByTestId('sync.state')).toContainText('Up to date');
  await expect(page.getByTestId('sync.lastSync')).toBeVisible();
  await page.getByTestId('sync.turnOff').click();
  await expect(page.getByTestId('shell.dialog')).toContainText('Turn off sync');
  await page.getByTestId('shell.dialog.cancel').click();
  await expect(page.getByTestId('sync.target.path')).toBeVisible();
  await page.getByTestId('sync.turnOff').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('sync.chooseFolder')).toBeVisible();
  await expect(page.getByTestId('sync.state')).toContainText('Off');
});

test('the review list shows the conflict and both holds with their changes; each action resolves', async ({
  page,
}, testInfo) => {
  await openApp(page, app, { scenario: 'sync' });
  await page.emulateMedia({ colorScheme: 'light' });
  await openSync(page);
  const review = page.getByTestId('sync.review');
  await expect(review.locator('[data-testid^="sync.item."][data-testid$=".row"]')).toHaveCount(3);
  await expect(page.getByTestId('sync.item.sync-item-conflict.row')).toContainText('prod-eu');
  await expect(page.getByTestId('sync.item.sync-item-endpoint.row')).toContainText('staging-db2.example.com');
  await expect(page.getByTestId('sync.item.sync-item-runs-code.row')).toContainText(
    'PRAGMA foreign_keys = ON;',
  );
  await expect(page.getByTestId('sync.item.sync-item-runs-code.row')).toContainText(
    'Runs code on this computer',
  );
  await page.screenshot({ path: testInfo.outputPath('sync-light.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('sync-dark.png'), fullPage: true });

  await page.getByTestId('sync.item.sync-item-endpoint.apply').click();
  await expect(page.getByTestId('sync.item.sync-item-endpoint.row')).toHaveCount(0);
  await page.getByTestId('sync.item.sync-item-runs-code.keep').click();
  await expect(page.getByTestId('sync.item.sync-item-runs-code.row')).toHaveCount(0);
  await page.getByTestId('sync.item.sync-item-conflict.useOther').click();
  await expect(page.getByTestId('sync.review.empty')).toBeVisible();
});

test('the whole section works by keyboard alone', async ({ page }) => {
  await openApp(page, app, { scenario: 'sync' });
  await openSync(page);
  const scope = page.getByTestId('sync.scope.settings');
  await scope.focus();
  await page.keyboard.press('Space');
  await expect(scope).toHaveAttribute('data-state', 'unchecked');
  // Sync now sits above the scopes: walk back to it.
  const now = page.getByTestId('sync.now');
  for (let i = 0; i < 20 && !(await now.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Shift+Tab');
  await expect(now).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sync.state')).toContainText('Up to date');
  const keep = page.getByTestId('sync.item.sync-item-runs-code.keep');
  await keep.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sync.item.sync-item-runs-code.row')).toHaveCount(0);
});

test('the status bar item shows the review count and opens Settings → Sync', async ({ page }) => {
  await openApp(page, app, { scenario: 'sync' });
  await openSqlite(page);
  const item = page.getByTestId('sync.statusItem');
  await expect(item).toBeVisible();
  await expect(item).toContainText('3');
  await item.click();
  await expect(page.getByTestId('sync.section')).toBeVisible();
});

test('the status bar item is absent while sync is off', async ({ page }) => {
  await openApp(page, app);
  await openSqlite(page);
  await expect(page.getByTestId('shell.statusbar')).toBeVisible();
  await expect(page.getByTestId('sync.statusItem')).toHaveCount(0);
});
