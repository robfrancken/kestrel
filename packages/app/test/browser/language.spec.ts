import { expect, type Page } from '@playwright/test';

import { openApp, openPalette, test, type MockApp } from './_harness';

// WP 5.22 §3.3: the interface language in Settings → General, on the dev server (a dev build, so the pseudo-languages
// are offered). Picking one switches the window without a reload; anything it lacks shows in English. The pseudo
// catalogs themselves arrive with PR 5, so here the text stays English under en-XA. Light and dark screenshots go to
// test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const CONTROL = 'settings.setting.general.language.control';

async function openGeneral(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Comma');
  await expect(page.getByTestId('settings.view')).toBeVisible();
  await page.getByTestId('settings.search').fill('language');
  await expect(page.getByTestId(CONTROL)).toBeVisible();
}

test('lists System, English and the pseudo-languages, and switches live from the keyboard', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await page.emulateMedia({ colorScheme: 'light' });
  await openGeneral(page);
  const control = page.getByTestId(CONTROL);
  await expect(control).toHaveValue('system');
  await expect(page.getByTestId('settings.language.option.system')).toHaveText('System (English)');
  await expect(page.getByTestId('settings.language.option.en')).toHaveText('English');
  await expect(page.getByTestId('settings.language.option.en-XA')).toHaveText('Pseudo: accented and longer');
  await expect(page.getByTestId('settings.language.option.ar-XB')).toHaveText('Pseudo: right to left');
  await page.screenshot({ path: testInfo.outputPath('language-light.png') });

  // Keyboard only: Tab from the search to the control, then type-ahead picks "Pseudo: accented and longer".
  await page.getByTestId('settings.search').focus();
  for (let i = 0; i < 10 && !(await control.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(control).toBeFocused();
  await page.keyboard.type('P');
  await expect(control).toHaveValue('en-XA');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  // No reload: the view is still open, and its text is English where the language has none.
  await expect(page.getByTestId('settings.view')).toBeVisible();
  await expect(page.getByTestId('settings.setting.general.language.label')).toHaveText('Language');
  expect(errors).toEqual([]);
});

test('right to left mirrors html, System switches back, and the palette follows', async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  await openApp(page, app, { errors });
  await openGeneral(page);
  const control = page.getByTestId(CONTROL);
  await control.selectOption('ar-XB');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar-XB');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  // The theme follows the system by default.
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: testInfo.outputPath('language-dark-rtl.png') });

  await control.selectOption('system');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings.view')).toBeHidden();

  // The palette's command titles come through t(), in the shown language: English here.
  await openPalette(page);
  await page.getByTestId('shell.palette.input').fill('toggle light and dark');
  await expect(page.getByTestId('shell.palette')).toContainText('Toggle light and dark');
  await page.keyboard.press('Escape');
  expect(errors).toEqual([]);
});

test("a stored language the build doesn't offer shows System with a note, in the system language", async ({
  page,
}) => {
  await openApp(page, app, { settings: { 'general.language': 'zz' } });
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await openGeneral(page);
  await expect(page.getByTestId(CONTROL)).toHaveValue('system');
  await expect(page.getByTestId('settings.language.notOffered')).toContainText(
    "zz isn't available in this version, so the system language is used",
  );
});
