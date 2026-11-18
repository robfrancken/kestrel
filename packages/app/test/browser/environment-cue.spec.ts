import { expect, type Page } from '@playwright/test';

import { cssColor, leaveHome, type MockApp, openApp, openPalette, test } from './_harness';
import { paintedContrast, paintedHue } from './_harness/paint';
import { openConnection, openSqlite, openTable, PROD_EU } from './a11y/screens';

// Design-language design §3 item 5, DL7 and §7 item 7, SAFE-4 (amended 2026-10-19): production and staging tint the
// whole title bar in the cue colour (the maintainer, 2026-11-15: the tint alone, no line along the top) and get the
// status bar's environment badge; local keeps the bar's own surface and gets the neutral badge. Production is always
// red; a staging connection's own colour draws the tint, never the badge. The title bar's text is measured as the
// page paints it. Screenshots at 1280 px go to test-results/.

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const STAGING_SHOP = '0191f0a0-0000-7000-8000-000000000002';

/** The colour the title bar computes to when tinted in `cue` ([data-env-tint] in the ui-kit's styles.css). */
const tintOf = (page: Page, cue: string): Promise<string> =>
  cssColor(page, `color-mix(in oklab, ${cue} var(--env-tint-amount), var(--sidebar))`);

/** Production and staging: the whole title bar tinted in `cue`, with no line along the top, and its text readable. */
async function expectLoudCue(page: Page, cue: string): Promise<void> {
  const bar = page.getByTestId('shell.titlebar');
  await expect(bar).toHaveAttribute('data-env-tint', '');
  await expect(bar).toHaveCSS('background-color', await tintOf(page, cue));
  await expect(page.getByTestId('shell.envCue.hairline')).toHaveCount(0);
  for (const text of [
    bar.getByTestId('shell.titlebar.crumb.applet').locator('span'),
    bar.getByTestId('shell.titlebar.crumb.connection').locator('span'),
    bar.locator('[data-testid="shell.titlebar.breadcrumb"] ol'),
  ]) {
    expect(await paintedContrast(text, 'shell.titlebar')).toBeGreaterThanOrEqual(4.5);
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

      // Production: the whole title bar tinted red and the red production pill. The UI design pass of 2026-11-12 replaced the outlined
      // pill with the v2 status badge (SAFE-4, #618; the badge, #652): a soft red fill, red text and a red dot, no
      // outline.
      await openConnection(page, 'prod-eu', PROD_EU);
      await expectLoudCue(page, 'var(--env-production)');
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

      // Staging without a colour of its own: the bar tinted amber (its own tint token since the UI hunt of 2026-11-15),
      // the amber pill.
      await openConnection(page, 'staging-shop', STAGING_SHOP);
      await expectLoudCue(page, 'var(--env-staging-tint)');
      await expect(page.getByTestId('safety.environment.badge')).toHaveCSS(
        'color',
        await cssColor(page, 'var(--env-staging-text)'),
      );
      await page.screenshot({ path: testInfo.outputPath(`staging-${theme}-${shape}.png`) });

      // A local connection: no tint, the neutral pill.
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
  test(`a staging connection's own colour draws the tint, not the pill (${theme})`, async ({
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
    await expectLoudCue(page, '#7c3aed');
    const pill = page.getByTestId('safety.environment.badge');
    await expect(pill).toHaveCSS('background-color', await cssColor(page, 'var(--env-staging-soft)'));
    await expect(page.getByTestId('shell.inset')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`staging-violet-${theme}.png`) });
  });
}

// UI hunt 3 (#13): these dark themes' staging colours are orange-reds next to their production reds, and their bars
// looked alike. Staging's bar is amber, at least 30° of hue from production's.
for (const theme of ['nord', 'solarized-dark', 'dracula'] as const) {
  test(`staging's title bar never looks like production's (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await openApp(page, app, { settings: { 'appearance.theme': 'dark', 'appearance.darkTheme': theme } });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await openConnection(page, 'prod-eu', PROD_EU);
    await expectLoudCue(page, 'var(--env-production)');
    const production = await paintedHue(page.getByTestId('shell.titlebar'));
    await openConnection(page, 'staging-shop', STAGING_SHOP);
    await expectLoudCue(page, 'var(--env-staging-tint)');
    const staging = await paintedHue(page.getByTestId('shell.titlebar'));
    expect(staging).toBeGreaterThanOrEqual(25);
    expect(staging).toBeLessThanOrEqual(60);
    const apart = Math.abs(staging - production);
    expect(Math.min(apart, 360 - apart)).toBeGreaterThanOrEqual(30);
  });
}

// UI hunt 4: a reload with prod-eu's tabs restored opens on Home (home design H4). Home isn't the database applet, so
// its title bar takes the Project environment's cue (none here), not prod-eu's (SAFE-4, "What sets the cue"). The
// restored connection reopens once the database applet is on screen, so its host-key question waits for it rather
// than showing over Home (the maintainer's call, 2026-11-18).
test('a restored production connection neither tints Home nor asks over it', async ({ page }) => {
  await openApp(page, app);
  await openConnection(page, 'prod-eu', PROD_EU);
  await expectLoudCue(page, 'var(--env-production)');
  await page.waitForTimeout(700); // the workspace autosave

  await page.reload();
  const bar = page.getByTestId('shell.titlebar');
  const hostKey = page.getByTestId('connections.prompt.hostKey');
  await expect(page.getByTestId('shell.home')).toBeVisible();
  await expect(bar).not.toHaveAttribute('data-env-tint');
  // The reopen used to reach its host-key question over Home well within this.
  await page.waitForTimeout(2500);
  await expect(hostKey).toHaveCount(0);
  await expect(bar).not.toHaveAttribute('data-env-tint');

  await leaveHome(page);
  await expect(hostKey).toBeVisible();
  await page.getByTestId('connections.prompt.hostKey.acceptOnce').click();
  const secret = page.getByTestId('connections.prompt.secret.input');
  await expect(secret.or(page.getByTestId('explorer.header.name')).first()).toBeVisible();
  if (await secret.isVisible()) {
    await secret.fill('password');
    await page.keyboard.press('Enter');
  }
  await expect(page.getByTestId('explorer.header.name')).toHaveText('prod-eu');
  await expectLoudCue(page, 'var(--env-production)');
});
