import { expect, test, type Page } from '@playwright/test';
import type { BuiltinThemeId } from '@suite/contracts';
import { BUILTIN_THEMES, themeVariables } from '@suite/ui-kit/themes';

import { openApp, startMockApp, type MockApp } from './_harness';

// Theming design §3 and §7 (APP-3): in system mode the light and dark picks follow the OS, every token on <html> is
// the active theme's after each switch, and nothing reloads; a card in Settings switches the theme live.

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

/** Every theme token as the page computes it on <html>. */
const computedTokens = (page: Page, names: string[]): Promise<string[]> =>
  page.evaluate((list) => {
    const style = getComputedStyle(document.documentElement);
    return list.map((name) => style.getPropertyValue(name).trim());
  }, names);

async function expectTheme(page: Page, id: BuiltinThemeId): Promise<void> {
  const theme = BUILTIN_THEMES[id];
  const variables = themeVariables(theme);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', id);
  await expect(html).toHaveClass(theme.kind === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
  expect(
    await computedTokens(
      page,
      variables.map(([name]) => name),
    ),
  ).toEqual(variables.map(([, value]) => value));
}

test(
  'system mode follows the OS between the light and the dark pick, rewriting every token',
  { tag: ['@APP-3'] },
  async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openApp(page, app, {
      settings: {
        'appearance.theme': 'system',
        'appearance.lightTheme': 'solarized-light',
        'appearance.darkTheme': 'nord',
      },
    });
    // A marker on this document: a reload would drop it.
    await page.evaluate(() => Object.assign(window, { themesSpecMarker: true }));
    await expectTheme(page, 'solarized-light');
    for (const [scheme, id] of [
      ['dark', 'nord'],
      ['light', 'solarized-light'],
      ['dark', 'nord'],
    ] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expectTheme(page, id);
    }
    expect(await page.evaluate(() => 'themesSpecMarker' in window)).toBe(true);
  },
);

test('a theme card in Settings applies at once', { tag: ['@APP-3'] }, async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { settings: { 'appearance.theme': 'system' } });
  await expectTheme(page, 'graphite');
  await page.keyboard.press('ControlOrMeta+Comma');
  await expect(page.getByTestId('settings.themes.dark')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('settings-theme-cards.png') });
  await page.getByTestId('settings.themes.card.dracula').click();
  await expectTheme(page, 'dracula');
  await expect(page.getByTestId('settings.themes.card.dracula')).toHaveAttribute('aria-checked', 'true');
});

// Review Focus 5: before the app applies a theme, the page lets the window's background (the last theme's, set by
// the main process) show through, so a dark theme doesn't flash white at start.
test('the page shows the window background until a theme applies', { tag: ['@APP-3'] }, async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app);
  const bodyBackground = (): Promise<string> =>
    page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const themed = await bodyBackground();
  expect(themed).not.toBe('rgba(0, 0, 0, 0)');
  // The state before the shell starts: no data-theme yet, #app still empty.
  const before = await page.evaluate(() => {
    const html = document.documentElement;
    const root = document.querySelector('#app');
    const theme = html.dataset['theme'] ?? '';
    const children = [...(root?.childNodes ?? [])];
    html.removeAttribute('data-theme');
    root?.replaceChildren();
    const background = getComputedStyle(document.body).backgroundColor;
    root?.replaceChildren(...children);
    html.dataset['theme'] = theme;
    return background;
  });
  expect(before).toBe('rgba(0, 0, 0, 0)');
  expect(await bodyBackground()).toBe(themed);
});

// Theming design §5 (Settings UI), on the mock's `themes` scenario: custom themes sit with the built-ins of their
// kind, apply from their card, show their problems, and New from current… adds a card.
test('a custom theme card applies its theme at once', { tag: ['@APP-3'] }, async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { scenario: 'themes', settings: { 'appearance.theme': 'system' } });
  await page.keyboard.press('ControlOrMeta+Comma');
  const midnight = page.getByTestId('settings.themes.card.custom:midnight');
  await expect(midnight).toBeVisible();
  await expect(page.locator('label', { has: midnight })).toContainText('Custom');
  await page.screenshot({ path: testInfo.outputPath('settings-custom-theme-cards.png') });
  await midnight.click();
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'custom:midnight');
  expect(await computedTokens(page, ['--primary', '--background'])).toEqual([
    '#88c0d0',
    BUILTIN_THEMES.nord.tokens.background,
  ]);
});

test("a custom theme's problems open from its card", { tag: ['@APP-3'] }, async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openApp(page, app, { scenario: 'themes' });
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByTestId('settings.themes.card.custom:low-contrast.problems').click();
  const problems = page.getByTestId('settings.themes.problems');
  await expect(problems).toContainText('env.production');
  await expect(problems).toContainText('replaced by the base theme');
});

test('New from current… adds a copy of the theme on screen', { tag: ['@APP-3'] }, async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { scenario: 'themes', settings: { 'appearance.darkTheme': 'nord' } });
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByTestId('settings.themes.newFromCurrent').click();
  const copy = page.getByTestId('settings.themes.card.custom:nord-copy');
  await expect(copy).toBeVisible();
  await expect(page.locator('label', { has: copy })).toContainText('Nord copy');
});
