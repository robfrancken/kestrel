import { expect, type Page } from '@playwright/test';
import { BUILTIN_THEME_IDS, type BuiltinThemeId, type Settings } from '@suite/contracts';
import { BUILTIN_THEMES, SHAPE_RADII, themeVariables } from '@suite/ui-kit/themes';

import { openApp, test, type MockApp } from './_harness';
import { openConnection, PROD_EU, runQuery } from './a11y/screens';

// Theming design §3 and §7 (APP-3): in system mode the light and dark picks follow the OS, every token on <html> is
// the active theme's after each switch, and nothing reloads; a card in Settings switches the theme live.
// Design-language D5 (§5): the shape cards switch the shape live, and every built-in theme is saved as screenshots in
// both shapes.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

/** The settings that show built-in `id` from the start: its mode, and it as that mode's pick. */
function showing(id: BuiltinThemeId): Partial<Settings> {
  const { kind } = BUILTIN_THEMES[id];
  return {
    'appearance.theme': kind,
    [kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme']: id,
  };
}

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
  await page.getByTestId('settings.sections.appearance').click();
  await expect(page.getByTestId('settings.themes.dark')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('settings-theme-cards.png') });
  await page.getByTestId('settings.themes.card.dracula').click();
  await expectTheme(page, 'dracula');
  await expect(page.getByTestId('settings.themes.card.dracula')).toHaveAttribute('aria-checked', 'true');
});

test("the shape cards switch every card's corners live", { tag: ['@APP-3'] }, async ({ page }, testInfo) => {
  for (const id of ['indigo', 'paper'] as const) {
    await openApp(page, app, { settings: showing(id) });
    await page.keyboard.press('ControlOrMeta+Comma');
    await page.getByTestId('settings.sections.appearance').click();
    await expect(page.getByTestId('settings.shape')).toBeVisible();
    await page.getByTestId('settings.shape').scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`settings-appearance-${id}.png`) });
  }

  const radius = (selector: string, testid: string) =>
    page
      .locator(selector, { has: page.getByTestId(testid) })
      .evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
  const themeCard = () => radius('[data-theme-card]', 'settings.themes.card.nord');
  const shapeCard = (shape: 'crisp' | 'soft') => radius('[data-shape-card]', `settings.shape.${shape}`);
  const html = page.locator('html');

  await expect(html).toHaveAttribute('data-shape', 'crisp');
  expect([await themeCard(), await shapeCard('crisp'), await shapeCard('soft')]).toEqual([
    SHAPE_RADII.crisp.card,
    SHAPE_RADII.crisp.card,
    SHAPE_RADII.soft.card,
  ]);
  await page.getByTestId('settings.shape.soft').click();
  await expect(html).toHaveAttribute('data-shape', 'soft');
  await expect(page.getByTestId('settings.shape.soft')).toHaveAttribute('aria-checked', 'true');
  // Each shape card keeps its own corners; the theme cards follow the setting.
  await expect.poll(themeCard).toBe(SHAPE_RADII.soft.card);
  expect([await shapeCard('crisp'), await shapeCard('soft')]).toEqual([
    SHAPE_RADII.crisp.card,
    SHAPE_RADII.soft.card,
  ]);
  await page.screenshot({ path: testInfo.outputPath('settings-appearance-paper-soft.png') });

  // reka-ui checks a radio the arrow keys focus only while the key is down (a press releases it at once).
  await page.keyboard.down('ArrowLeft');
  await expect(page.getByTestId('settings.shape.crisp')).toBeFocused();
  await expect(html).toHaveAttribute('data-shape', 'crisp');
  await page.keyboard.up('ArrowLeft');
});

// Design-language design §5: the welcome view and a production query tab in every built-in theme and both shapes,
// saved as screen-<theme>-<shape>-<scene>.png (no pixel baselines).
for (const theme of BUILTIN_THEME_IDS) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`screenshots in the ${theme} theme, ${shape}`, async ({ page }, testInfo) => {
      const { kind } = BUILTIN_THEMES[theme];
      const errors: string[] = [];
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      await openApp(page, app, { errors, settings: { ...showing(theme), 'appearance.shape': shape } });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveAttribute('data-shape', shape);
      const save = (scene: string) =>
        page.screenshot({ path: testInfo.outputPath(`screen-${theme}-${shape}-${scene}.png`) });

      await expect(page.getByTestId('connections.welcome')).toBeVisible();
      await save('welcome');
      await openConnection(page, 'prod-eu', PROD_EU);
      await runQuery(page, 'SELECT * FROM orders;');
      await save('production-query');
      expect(errors).toEqual([]);
    });
  }
}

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
  await page.getByTestId('settings.sections.appearance').click();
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
  await page.getByTestId('settings.sections.appearance').click();
  // The second UI hunt, finding 17: Delete theme… stays inside its card, beside or under the problem count.
  const remove = page.getByTestId('settings.themes.card.custom:low-contrast.remove');
  const card = page.locator('[data-theme-card]', { has: remove });
  const [inner, outer] = await Promise.all([remove.boundingBox(), card.boundingBox()]);
  expect(inner && outer && inner.x >= outer.x && inner.x + inner.width <= outer.x + outer.width).toBe(true);
  await page.getByTestId('settings.themes.card.custom:low-contrast.problems').click();
  const problems = page.getByTestId('settings.themes.problems');
  await expect(problems).toContainText('env.production');
  await expect(problems).toContainText('replaced by the base theme');
  // Plain words first, the file's keys after them.
  await expect(problems.locator('li').first()).toContainText('Body text on the background has a contrast of');
  await expect(problems.getByTestId('settings.themes.problems.keys').first()).toHaveText(
    'tokens.foreground on tokens.background',
  );
});

test('New from current… adds a copy of the theme on screen', { tag: ['@APP-3'] }, async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openApp(page, app, { scenario: 'themes', settings: { 'appearance.darkTheme': 'nord' } });
  await page.keyboard.press('ControlOrMeta+Comma');
  await page.getByTestId('settings.sections.appearance').click();
  await page.getByTestId('settings.themes.newFromCurrent').click();
  const copy = page.getByTestId('settings.themes.card.custom:nord-copy');
  await expect(copy).toBeVisible();
  await expect(page.locator('label', { has: copy })).toContainText('Nord copy');
});
