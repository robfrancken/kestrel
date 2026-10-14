import { expect, test } from '@playwright/test';

import { BUILTIN_THEMES, READY_THEME_IDS } from '../src/themes';
import { startGallery, type Gallery } from './gallery-server';

let gallery: Gallery;
let baseUrl: string;

test.beforeAll(async () => {
  gallery = await startGallery();
  baseUrl = gallery.url;
});

test.afterAll(async () => {
  await gallery.close();
});

// Theming design §7: a screenshot of the gallery in every built-in theme (saved, no pixel baseline), except the
// five whose palettes arrive with design-language D5 (until then copies of a Graphite twin).
for (const { id: theme, kind } of READY_THEME_IDS.map((id) => BUILTIN_THEMES[id])) {
  test(`the gallery renders every family in the ${theme} theme without console errors`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(`${baseUrl}?theme=${theme}`);
    await expect(page.getByTestId('gallery.ready')).toBeVisible();
    await expect(page.locator('section[data-testid^="gallery."]')).toHaveCount(66);
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
      kind === 'dark',
    );
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    await page.screenshot({ path: testInfo.outputPath(`gallery-${theme}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
