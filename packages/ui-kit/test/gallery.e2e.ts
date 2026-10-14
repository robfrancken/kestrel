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

// Theming design §7 and design-language design §5: a screenshot of the gallery in every built-in theme and both
// shapes (saved, no pixel baseline), except the five themes whose palettes arrive with design-language D5 (until then
// copies of a Graphite twin).
for (const { id: theme, kind } of READY_THEME_IDS.map((id) => BUILTIN_THEMES[id])) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`the gallery renders every family in the ${theme} theme, ${shape}, without console errors`, async ({
      page,
    }, testInfo) => {
      const errors: string[] = [];
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      page.on('pageerror', (error) => errors.push(error.message));

      await page.goto(`${baseUrl}?theme=${theme}&shape=${shape}`);
      await expect(page.getByTestId('gallery.ready')).toBeVisible();
      await expect(page.locator('section[data-testid^="gallery."]')).toHaveCount(66);
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
        kind === 'dark',
      );
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveAttribute('data-shape', shape);

      await page.screenshot({ path: testInfo.outputPath(`gallery-${theme}-${shape}.png`), fullPage: true });
      expect(errors).toEqual([]);
    });
  }
}

// Design-language D2 (Review Focus 4): the shape setting rewrites every radius step at once, without a reload, and
// the reduced-motion setting removes motion when the OS doesn't ask.
test('the shape and reduced-motion toggles switch the gallery live', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(`${baseUrl}?theme=graphite`);
  await expect(page.getByTestId('gallery.ready')).toBeVisible();
  const radius = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
  const button = '[data-testid="gallery.button"] [data-slot="button"]';
  const card = '[data-testid="gallery.card"] [data-slot="card"]';
  const trigger = page.getByTestId('gallery.dialog').getByRole('button').first();

  await expect(page.locator('html')).toHaveAttribute('data-shape', 'crisp');
  expect([await radius(button), await radius(card)]).toEqual(['5px', '7px']);
  await page.getByTestId('gallery.shape.soft').click();
  await expect(page.locator('html')).toHaveAttribute('data-shape', 'soft');
  // Controls with transition-all ease into the new radius.
  await expect.poll(async () => [await radius(button), await radius(card)]).toEqual(['10px', '16px']);

  const motion = () => trigger.evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(await motion()).toBe('0.12s');
  await page.getByTestId('gallery.reducedMotion').click();
  await expect(page.locator('html')).toHaveAttribute('data-reduced-motion', '');
  expect(parseFloat(await motion())).toBeLessThanOrEqual(0.00001);
});
