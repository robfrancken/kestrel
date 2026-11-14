import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from '../_harness';
import { activate, openByKeyboard, openTableByKeyboard } from './keyboard';
import { SCREENS } from './screens';

test.describe.configure({ timeout: 150_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

// WP 3.6 Task 2 (Review Focus 3): with prefers-reduced-motion, dialogs, overlays, menus and toasts don't animate.

/** The longest animation or transition on elements matching `selector`, in ms. */
const longestMotion = (page: Page, selector: string): Promise<number> =>
  page.evaluate((sel) => {
    const ms = (value: string) =>
      Math.max(
        ...value.split(',').map((v) => (v.trim().endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000)),
      );
    let longest = 0;
    for (const el of document.querySelectorAll(sel)) {
      for (const node of [el, ...el.querySelectorAll('*')]) {
        const style = getComputedStyle(node);
        longest = Math.max(longest, ms(style.animationDuration), ms(style.transitionDuration));
      }
    }
    return longest;
  }, selector);

const DIALOG = '[role="dialog"], [data-slot="dialog-overlay"]';

/**
 * Opens the command palette, a dialog on every screen. Add a database used to be the dialog here; it has been a page
 * since UI-4a, so the palette stands in.
 */
async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByTestId('shell.palette')).toBeVisible();
}

/** Opens a dialog, a menu and a toast, and checks each has no motion (≤ 0.01 ms). */
async function expectNoMotion(page: Page): Promise<void> {
  await openPalette(page);
  expect(await longestMotion(page, DIALOG)).toBeLessThanOrEqual(0.01);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shell.palette')).toBeHidden();

  await openByKeyboard(page, 'local.sqlite');
  await openTableByKeyboard(page, 'customers');
  await activate(page, 'grid.header.menu');
  await expect(page.getByTestId('grid.columnMenu.hide')).toBeVisible();
  expect(await longestMotion(page, '[role="menu"]')).toBeLessThanOrEqual(0.01);
  await page.keyboard.press('Escape');

  // A toast: Copy diagnostics confirms with one.
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.type('Copy diagnostics');
  await page.keyboard.press('Enter');
  const toast = page.locator('[data-sonner-toast]').first();
  await expect(toast).toBeVisible();
  expect(await longestMotion(page, '[data-sonner-toast]')).toBeLessThanOrEqual(0.01);
}

test('dialogs, overlays, menus and toasts have no motion under prefers-reduced-motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page, app);
  await expectNoMotion(page);
});

// Design-language D2 (Review Focus 4): appearance.reducedMotion removes motion even when the OS doesn't ask.
test('the app setting alone removes motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openApp(page, app, { settings: { 'appearance.reducedMotion': true } });
  await expectNoMotion(page);
});

test('dialogs and toasts animate when neither the OS nor the setting asks for reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openApp(page, app);
  await openPalette(page);
  expect(await longestMotion(page, DIALOG)).toBeGreaterThan(0.01);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shell.palette')).toBeHidden();

  // vue-sonner's stylesheet is loaded: the toaster floats over the app, and its toasts move.
  await page.keyboard.press('ControlOrMeta+K');
  await page.keyboard.type('Copy diagnostics');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
  expect(await page.locator('[data-sonner-toaster]').evaluate((el) => getComputedStyle(el).position)).toBe(
    'fixed',
  );
  expect(await longestMotion(page, '[data-sonner-toast]')).toBeGreaterThan(0.01);
});

// Design-language D4 (spec §7 item 5, ruling R15): nothing loops except functional progress indicators, and those stop
// under reduced motion. Checked over every main screen, with the OS preference and with the app setting alone.

/** The elements (and pseudo-elements) whose animation never ends: progress indicators and the caret, and the rest. */
const loopingElements = (page: Page): Promise<{ progress: string[]; other: string[] }> =>
  page.evaluate(() => {
    const progress: string[] = [];
    const other: string[] = [];
    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}.${String(el.getAttribute('class') ?? '').slice(0, 60)}`;
    for (const el of document.querySelectorAll('*')) {
      for (const pseudo of [null, '::before', '::after']) {
        const counts = getComputedStyle(el, pseudo).animationIterationCount.split(',');
        const names = getComputedStyle(el, pseudo).animationName.split(',');
        if (!counts.some((c, i) => c.trim() === 'infinite' && names[i]?.trim() !== 'none')) continue;
        // The text caret's blink (CodeMirror's cursor layer) is the editor's caret, not decoration; it stops with the
        // rest under reduced motion, which the first two checks cover.
        (el.closest('[role="status"], .cm-cursorLayer') ? progress : other).push(
          describe(el) + (pseudo ?? ''),
        );
      }
    }
    return { progress, other };
  });

for (const screen of SCREENS) {
  const reduced: [string, Parameters<Page['emulateMedia']>[0], Record<string, boolean>][] = [
    ['the OS asks', { reducedMotion: 'reduce' }, {}],
    ['only the app setting asks', { reducedMotion: 'no-preference' }, { 'appearance.reducedMotion': true }],
  ];
  for (const [how, media, settings] of reduced) {
    test(`no animation loops under reduced motion, ${how}: ${screen.name}`, async ({ page }) => {
      await page.emulateMedia(media);
      await openApp(page, app, {
        scenario: screen.scenario,
        settings: { ...screen.settings, ...settings },
      });
      await screen.open(page);
      const { progress, other } = await loopingElements(page);
      expect([...progress, ...other]).toEqual([]);
    });
  }

  test(`only progress indicators loop without reduced motion: ${screen.name}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openApp(page, app, { scenario: screen.scenario, settings: screen.settings });
    await screen.open(page);
    expect((await loopingElements(page)).other).toEqual([]);
  });
}
