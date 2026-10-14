import { expect, test } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from './_harness';
import { openByKeyboard, openTableByKeyboard } from './a11y/keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

// Design-language design §2.1 and DL5: the UI draws in Geist and data in Geist Mono, both bundled and loaded locally.

test('the UI is Geist, the grid Geist Mono, and both are loaded', async ({ page }) => {
  await openApp(page, app);
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Geist"?,/);

  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');
  const cell = page.locator('[data-row="0"] [role="gridcell"]').first();
  expect(await cell.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Geist Mono"?,/);

  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([document.fonts.load('13px Geist'), document.fonts.load('12px "Geist Mono"')]);
    // check() is also true for a family with no faces at all, so count the loaded faces as well.
    const faces = (family: string) =>
      [...document.fonts].filter(
        (face) => face.family.replace(/"/g, '') === family && face.status === 'loaded',
      ).length;
    return {
      ui: document.fonts.check('13px Geist') && faces('Geist') > 0,
      mono: document.fonts.check('12px "Geist Mono"') && faces('Geist Mono') > 0,
    };
  });
  expect(loaded).toEqual({ ui: true, mono: true });
});
