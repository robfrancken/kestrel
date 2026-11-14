import { expect, type Locator, type Page } from '@playwright/test';

import { cssColor, type MockApp, openApp, openPalette, test } from './_harness';
import { openConnection, openSqlite, openTable, PROD_EU } from './a11y/screens';

// Design-language design §3 item 5, DL7 and §7 item 7, SAFE-4 (amended 2026-10-19): production and staging get a
// solid 2 px top line and the outlined pill with a ringed dot in the status bar; local gets the neutral pill only.
// Production also tints the whole title bar red (restored after #618 quieted it to the line); staging and local keep
// the bar's own surface. Production is always red; a staging connection's own colour draws the line, never the pill. The title bar's text is measured as the page paints
// it. Screenshots at 1280 px go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';

/** The colour the title bar computes to when tinted in `cue` ([data-env-tint] in the ui-kit's styles.css). */
const tintOf = (page: Page, cue: string): Promise<string> =>
  cssColor(page, `color-mix(in oklab, ${cue} var(--env-tint-amount), var(--sidebar))`);

/**
 * The WCAG contrast of an element's text as the page paints it: the title bar's colour and every surface between it
 * and the element (a translucent field included), composited on a canvas, under the text's colour.
 */
function paintedContrast(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('no 2D canvas');
    const paint = (color: string): [number, number, number] => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
      return [r, g, b];
    };
    const layers: string[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) {
      layers.unshift(getComputedStyle(node).backgroundColor);
      if (node.getAttribute('data-testid') === 'shell.titlebar') break;
    }
    let background: [number, number, number] = [0, 0, 0];
    for (const layer of layers) background = paint(layer);
    const text = paint(getComputedStyle(element).color);
    const luminance = (rgb: [number, number, number]): number => {
      const [r, g, b] = rgb.map((channel) => {
        const c = channel / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [hi, lo] = [luminance(text), luminance(background)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  });
}

/**
 * Production and staging: the solid 2 px line in `cue` (UI-1). With `tinted` (production) the whole title bar is
 * tinted in it; otherwise it keeps its surface. Either way its text stays readable.
 */
async function expectLoudCue(page: Page, cue: string, tinted: boolean): Promise<void> {
  const line = page.getByTestId('shell.envCue.hairline');
  const color = await cssColor(page, cue);
  await expect.poll(() => line.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(color);
  expect(await line.evaluate((el) => getComputedStyle(el).backgroundImage)).toBe('none');
  expect(await line.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  expect((await line.boundingBox())?.height).toBe(2);
  expect((await line.boundingBox())?.width).toBe(1280);
  const bar = page.getByTestId('shell.titlebar');
  if (tinted) {
    await expect(bar).toHaveAttribute('data-env-tint', '');
    await expect(bar).toHaveCSS('background-color', await tintOf(page, cue));
  } else {
    await expect(bar).not.toHaveAttribute('data-env-tint');
    await expect(bar).toHaveCSS('background-color', await cssColor(page, 'var(--sidebar)'));
  }
  for (const text of [
    bar.getByTestId('shell.titlebar.crumb.applet').locator('span'),
    bar.getByTestId('shell.titlebar.crumb.connection').locator('span'),
    bar.locator('[data-testid="shell.titlebar.breadcrumb"] ol'),
  ]) {
    expect(await paintedContrast(text)).toBeGreaterThanOrEqual(4.5);
  }
  // Board PatTitleBar: the breadcrumb in the middle of the bar, the chip on its right.
  const barBox = await bar.boundingBox();
  const crumbs = await bar.locator('[data-testid="shell.titlebar.breadcrumb"] ol').boundingBox();
  const chip = await bar.getByTestId('shell.titlebar.envCue').boundingBox();
  expect(barBox && crumbs && chip).toBeTruthy();
  if (!barBox || !crumbs || !chip) return;
  expect(chip.x).toBeGreaterThan(crumbs.x + crumbs.width);
  expect(chip.x + chip.width).toBeGreaterThan(barBox.x + barBox.width - 24);
}

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`environment cues and the palette (${theme}, ${shape})`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      await openApp(page, app, {
        settings: { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape },
      });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

      // Production: the red line, the whole title bar tinted red and the red production pill. The UI design pass of 2026-11-12 replaced the outlined
      // pill with the v2 status badge (SAFE-4, #618; the badge, #652): a soft red fill, red text and a red dot, no
      // outline.
      await openConnection(page, 'prod-eu', PROD_EU);
      await expectLoudCue(page, 'var(--env-production)', true);
      const pill = page.getByTestId('safety.environment.badge');
      await expect(pill).toBeVisible();
      await expect(pill).toHaveCSS('background-color', await cssColor(page, 'var(--env-production-soft)'));
      await expect(pill).toHaveCSS('color', await cssColor(page, 'var(--env-production-text)'));
      await expect(pill.getByTestId('shared.environmentBadge.dot')).toHaveCSS(
        'background-color',
        await cssColor(page, 'var(--env-production)'),
      );
      await expect(page.getByTestId('shell.inset')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`production-${theme}-${shape}.png`) });

      // The palette names the window's environment; the highlighted command sits on a soft grey fill (UI design pass
      // v2, board ShellPalette, #695: it replaced the inset ring).
      await openPalette(page);
      await expect(page.getByTestId('shell.palette.scope')).toContainText('prod-eu · Production');
      const selected = page.locator(
        '[data-testid="shell.palette.list"] [role="option"][aria-selected="true"]',
      );
      await expect(selected).toHaveCSS('background-color', await cssColor(page, 'var(--neutral-soft)'));
      await expect(page.getByTestId('shell.palette.hint.run')).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`palette-${theme}-${shape}.png`) });
      await page.keyboard.press('Escape');

      // Staging without a colour of its own: the amber line (no tint), the outlined amber pill.
      await openConnection(page, 'staging-shop', STAGING_SHOP);
      await expectLoudCue(page, 'var(--env-staging)', false);
      await expect(page.getByTestId('safety.environment.badge')).toHaveCSS(
        'color',
        await cssColor(page, 'var(--env-staging-text)'),
      );
      await page.screenshot({ path: testInfo.outputPath(`staging-${theme}-${shape}.png`) });

      // A local connection: no line, no tint, the neutral pill.
      const bar = page.getByTestId('shell.titlebar');
      await openSqlite(page);
      await expect(page.getByTestId('shell.envCue.hairline')).toHaveCount(0);
      await expect(bar).not.toHaveAttribute('data-env-tint');
      await expect(bar).toHaveCSS('background-color', await cssColor(page, 'var(--sidebar)'));
      await expect(page.getByTestId('safety.environment.badge')).toHaveText('Local');
      await openTable(page, 'customers');
      await page.screenshot({ path: testInfo.outputPath(`local-${theme}-${shape}.png`) });
    });
  }
}

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`a staging connection's own colour draws the line, not the pill (${theme})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openApp(page, app, { settings: { 'appearance.theme': kind, [pick]: theme } });
    // Violet, one of the connection form's swatches.
    const row = page
      .locator('[data-testid^="connections.tree.row."]')
      .filter({ hasText: 'staging-shop' })
      .first();
    await row.focus();
    await page.keyboard.press('F2');
    await expect(page.getByTestId('connections.form.body')).toBeVisible();
    await page.getByTestId('connections.form.more.toggle').click();
    await page.getByTestId('connections.form.color.#7c3aed').focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('connections.form.save').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('connections.form')).toBeHidden();
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0, { timeout: 15_000 });

    await openConnection(page, 'staging-shop', STAGING_SHOP);
    await expectLoudCue(page, '#7c3aed', false);
    const pill = page.getByTestId('safety.environment.badge');
    await expect(pill).toHaveCSS('background-color', await cssColor(page, 'var(--env-staging-soft)'));
    await expect(page.getByTestId('shell.inset')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`staging-violet-${theme}.png`) });
  });
}
