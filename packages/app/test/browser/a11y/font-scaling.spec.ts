/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { openByKeyboard, openTableByKeyboard, tabTo } from './keyboard';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

// WP 3.6 Task 2 (Review Focus 4): at 200% zoom, and at the largest UI font size (appearance.uiFontSize 16), the main
// screens keep their controls on screen and don't scroll sideways. Screenshots go to test-results/a11y/scaling/.

const OUT = fileURLToPath(new URL('../../../../../test-results/a11y/scaling', import.meta.url));

/**
 * Nothing scrolls the page sideways, and no visible control is cut off: past the window's right edge, or by an
 * ancestor that hides its overflow. An ancestor that scrolls (auto, scroll) lets the user reach it, so that's fine.
 */
async function expectNoOverflow(page: Page): Promise<void> {
  const problems = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > width + 1)
      out.push(`page scrolls sideways: ${document.documentElement.scrollWidth} > ${width}`);
    for (const el of document.querySelectorAll<HTMLElement>('button, input, [role="tab"], [role="dialog"]')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const name = el.getAttribute('data-testid') ?? el.tagName;
      let clipped = false;
      let scrolls = false;
      for (let p = el.parentElement; p && !scrolls && !clipped; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === 'auto' || o === 'scroll') scrolls = true;
        else if (o === 'hidden' || o === 'clip') {
          const box = p.getBoundingClientRect();
          // Entirely outside is hidden on purpose (an off-screen item); partly cut is a clip.
          const partly = r.right > box.right + 1 && r.left < box.right - 1;
          if (partly) clipped = true;
        }
      }
      if (clipped) out.push(`${name} is cut off`);
      else if (!scrolls && r.right > width + 1) out.push(`${name} past the edge`);
    }
    return out;
  });
  expect(problems).toEqual([]);
}

for (const mode of ['zoom 200%', 'font 16'] as const) {
  test(`main screens at ${mode}`, async ({ page }) => {
    // 200% browser zoom halves the CSS viewport and doubles the pixel ratio.
    if (mode === 'zoom 200%') await page.setViewportSize({ width: 640, height: 400 });
    else await page.setViewportSize({ width: 1280, height: 800 });
    await openApp(page, app);
    if (mode === 'font 16') {
      await page.keyboard.press('ControlOrMeta+Comma');
      await page.getByTestId('settings.sections.appearance').click();
      const size = page.getByTestId('settings.setting.appearance.uiFontSize.control');
      await tabTo(page, 'settings.setting.appearance.uiFontSize.control');
      await size.selectOption('16').catch(async () => {
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.type('16');
        await page.keyboard.press('Enter');
      });
      await expect(page.locator('html')).toHaveAttribute('style', /--suite-ui-font-size: 16px/);
      await page.keyboard.press('Escape');
    }
    const shot = async (name: string) => {
      await expectNoOverflow(page);
      await page.screenshot({ path: `${OUT}/${name}-${mode.replace(/\W+/g, '-')}.png` });
    };
    await shot('welcome');
    await openByKeyboard(page, 'local.sqlite');
    await shot('explorer');
    await openTableByKeyboard(page, 'customers');
    await shot('table-browser');
    await page.keyboard.press('ControlOrMeta+K');
    await page.keyboard.type('New query tab');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('query.editor')).toBeVisible();
    await shot('query');
    // A dialog at this scale: the export dialog over the table.
    await page.keyboard.press('ControlOrMeta+K');
    await page.keyboard.type('Back up');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('transfer.backup.dialog')).toBeVisible();
    await shot('backup-dialog');
    await page.keyboard.press('Escape');
  });
}
