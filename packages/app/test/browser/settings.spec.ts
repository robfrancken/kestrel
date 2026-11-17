import { readFile } from 'node:fs/promises';

import { expect, type Page } from '@playwright/test';

import { openApp, openPalette, runFromPalette, settingsEntry, test, type MockApp } from './_harness';

// WP 2.7 browser flows: open with Mod+, search, change and reset settings, rebind a command and see it in the
// palette, toggle the theme live, export and re-import, and a keyboard-only walkthrough. Light and dark screenshots
// go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

async function openSettings(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Comma');
  await expect(page.getByTestId('settings.view')).toBeVisible();
}

async function search(page: Page, text: string): Promise<void> {
  await page.getByTestId('settings.search').fill(text);
}

test('opens with Mod+, searches, changes and resets a setting, and toggles the theme live', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openSettings(page);
  await page.screenshot({ path: testInfo.outputPath('settings-light.png') });

  await search(page, 'tab size');
  await expect(page.getByTestId('settings.setting.editor.tabSize')).toBeVisible();
  await expect(page.getByTestId('settings.setting.appearance.theme')).toBeHidden();
  const tabSize = page.getByTestId('settings.setting.editor.tabSize.control');
  await tabSize.fill('20');
  await tabSize.press('Enter');
  await expect(page.getByTestId('settings.setting.editor.tabSize.error')).toContainText('from 1 to 8');
  await tabSize.fill('4');
  await tabSize.press('Enter');
  await expect(page.getByTestId('settings.setting.editor.tabSize.error')).toBeHidden();
  const reset = page.getByTestId('settings.setting.editor.tabSize.reset');
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(tabSize).toHaveValue('2');
  // Reset shows only while the value differs from its default (UI bug hunt, finding 11).
  await expect(reset).toHaveCount(0);

  await search(page, '');
  await page.getByTestId('settings.sections.appearance').click();
  await page.getByTestId('settings.setting.appearance.theme.control.dark').click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('settings-dark.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings.view')).toBeHidden();

  await runFromPalette(page, 'toggle light and dark');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  expect(errors).toEqual([]);
});

// UI bug hunt, finding 3: at 1280 px no section label in the nav is cut off.
test('at 1280 px every section label in the nav shows in full', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openApp(page, app);
  await openSettings(page);
  const labels = page.locator('[data-testid^="settings.sections."] span');
  await expect(page.getByTestId('settings.sections.protection')).toContainText('Protected environments');
  const cut = await labels.evaluateAll((spans) =>
    spans.filter((span) => span.scrollWidth > span.clientWidth).map((span) => span.textContent),
  );
  expect(cut).toEqual([]);
});

// The second UI hunt, finding 3: at the smallest window, Export and Import fit their buttons.
test('at 800 × 500 the Export and Import buttons hold their words', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 500 });
  await openApp(page, app);
  await openSettings(page);
  for (const id of ['settings.export', 'settings.import']) {
    const button = page.getByTestId(id);
    await expect(button).toBeVisible();
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await expect(page.getByTestId('settings.import')).toHaveText('Import settings…');
});

test('rebinds a command and the palette shows it; the new shortcut runs it', async ({ page }, testInfo) => {
  await openApp(page, app);
  await openSettings(page);
  await page.getByTestId('settings.sections.keymap').click();
  await page.getByTestId('settings.keymap.search').fill('toggle light and dark');
  const row = page.getByTestId('settings.keymap.row.app.toggleTheme');
  await expect(row.getByTestId('settings.keymap.row.app.toggleTheme.binding')).toContainText('Not bound');
  await page.getByTestId('settings.keymap.app.toggleTheme.record').click();
  await expect(page.getByTestId('settings.keymap.recorder')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Alt+KeyY');
  await expect(row.getByTestId('settings.keymap.row.app.toggleTheme.source')).toContainText('Custom');
  await page.screenshot({ path: testInfo.outputPath('settings-keymap.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings.view')).toBeHidden();

  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('toggle light and dark');
  await expect(page.getByTestId('shared.shortcut.app.toggleTheme')).toBeVisible();
  await page.keyboard.press('Escape');
  const dark = await page.locator('html').evaluate((el) => el.classList.contains('dark'));
  await page.keyboard.press('ControlOrMeta+Alt+KeyY');
  if (dark) await expect(page.locator('html')).not.toHaveClass(/dark/);
  else await expect(page.locator('html')).toHaveClass(/dark/);
});

test('exports settings and imports them back', async ({ page }) => {
  await openApp(page, app);
  await openSettings(page);
  await settingsEntry(page, 'grid').click();
  // How NULL reads folds under "More: …".
  await page.getByTestId('settings.section.grid.more.toggle').click();
  const nullText = page.getByTestId('settings.setting.grid.nullText.control');
  await nullText.fill('(null)');
  await nullText.press('Enter');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('settings.export').click(),
  ]);
  const path = await download.path();
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ settings: { 'grid.nullText': '(null)' } });

  await page.getByTestId('settings.setting.grid.nullText.reset').click();
  await expect(nullText).toHaveValue('NULL');
  await page.getByTestId('settings.import.file').setInputFiles(path);
  // The import previews what changes and applies nothing until Apply (UI clarity audit item 22).
  await expect(page.getByTestId('settings.import.change.grid.nullText')).toContainText('(null)');
  await expect(nullText).toHaveValue('NULL');
  await page.getByTestId('settings.import.apply').click();
  await expect(page.getByTestId('settings.import.preview')).toHaveCount(0);
  await expect(nullText).toHaveValue('(null)');

  await page.getByTestId('settings.import.file').setInputFiles({
    name: 'broken.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{ not json'),
  });
  await expect(page.getByTestId('settings.import.error')).toContainText("isn't valid JSON");
  await expect(nullText).toHaveValue('(null)');
});

test('works from the keyboard alone', async ({ page }) => {
  await openApp(page, app);
  await openSettings(page);
  await page.getByTestId('settings.search').focus();
  await page.keyboard.type('word wrap');
  const toggle = page.getByTestId('settings.setting.editor.wordWrap.control');
  // The index of pages comes before the results in the Tab order.
  for (let i = 0; i < 40 && !(await toggle.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  // The section list moves with the arrow keys.
  await page.getByTestId('settings.search').fill('');
  await page.getByTestId('settings.sections.general').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings.sections.appearance')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByTestId('settings.sections.editor')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('settings.section.editor')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings.view')).toBeHidden();
});

test('Protected environments edits the safety ladder (suite principles F3)', async ({ page }, testInfo) => {
  await openApp(page, app);
  await page.emulateMedia({ colorScheme: 'light' });
  await openSettings(page);
  await page.getByTestId('settings.sections.protection').click();
  await expect(page.getByTestId('settings.protection.rung.production.write.preview')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.screenshot({ path: testInfo.outputPath('protection-light.png') });
  await page.getByTestId('settings.protection.rung.production.write.allow').click();
  await expect(page.getByTestId('settings.protection.looser.production.write')).toBeVisible();
  // The rows show one environment at a time: Production first, then the one picked.
  await page.getByTestId('settings.protection.env.staging').click();
  await page.getByTestId('settings.protection.readOnly.staging').click();
  await expect(page.getByTestId('settings.protection.readOnly.staging')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: testInfo.outputPath('protection-dark.png') });
  await page.getByTestId('settings.protection.reset').click();
  await expect(page.getByTestId('settings.protection.readOnly.staging')).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await page.getByTestId('settings.protection.env.production').click();
  await expect(page.getByTestId('settings.protection.rung.production.write.preview')).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.getByTestId('settings.protection.looser.production.write')).toBeHidden();
});
