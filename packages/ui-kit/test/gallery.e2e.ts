import { readdirSync } from 'node:fs';

import { expect, test } from '@playwright/test';

import { BUILTIN_THEMES } from '../src/themes';
import { startGallery, type Gallery } from './gallery-server';

/** One section per demo file (src/gallery/demos.ts), so a new part's demo needs no edit here. */
const FAMILIES = readdirSync(new URL('../src/gallery/demos/', import.meta.url)).filter((file) =>
  file.endsWith('Demo.vue'),
).length;

let gallery: Gallery;
let baseUrl: string;

test.beforeAll(async () => {
  gallery = await startGallery();
  baseUrl = gallery.url;
});

test.afterAll(async () => {
  await gallery.close();
});

// Theming design §7 and design-language design §5: a screenshot of the gallery in all thirteen built-in themes and
// both shapes (saved, no pixel baseline).
for (const { id: theme, kind } of Object.values(BUILTIN_THEMES)) {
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
      await expect(page.locator('section[data-testid^="gallery."]')).toHaveCount(FAMILIES);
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

// UI design pass (14 px body): a native select fits its text, descenders included, and stands as tall as the input and
// the select trigger it sits beside in a form, at the default size and the largest (appearance.uiFontSize).
for (const size of ['14px', '16px']) {
  test(`a native select fits its text and matches the other fields' height at ${size}`, async ({ page }) => {
    await page.goto(`${baseUrl}?theme=graphite`);
    await expect(page.getByTestId('gallery.ready')).toBeVisible();
    await page.evaluate((px) => document.documentElement.style.setProperty('--suite-ui-font-size', px), size);
    const measure = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => {
          const style = getComputedStyle(el);
          return {
            height: el.getBoundingClientRect().height,
            content: el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
            line: parseFloat(style.lineHeight),
          };
        });
    const select = await measure('[data-testid="gallery.native-select"] [data-slot="native-select"]');
    const input = await measure('[data-testid="gallery.input"] [data-slot="input"]');
    const trigger = await measure('[data-testid="gallery.select"] [data-slot="select-trigger"]');
    expect(select.line).toBeGreaterThan(0);
    expect(select.content).toBeGreaterThanOrEqual(select.line);
    expect(select.height).toBe(input.height);
    expect(select.height).toBe(trigger.height);
  });
}
