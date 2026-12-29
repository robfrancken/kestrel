import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import { encode } from 'uqr';

import { chooseProject, type MockApp, openApp, test } from './_harness';
import { openSiteMenu, siteMenu } from './_harness/sites';

// WP 13.18c (local sites Phase 3 plan §3.4, PR 15): the Share dialog, its QR code, the indicators and the tunnel tokens
// on the mock. The dialog starts at 60 minutes with the key on and Record visitors off; the key off warns; shop's Vite
// gets the warning; a tunnel says it is public. A LAN share names each address's interface, starts only on Share and
// the core's confirmation, and shows a QR code whose modules are exactly uqr's for the URL. `sites-shared` shows the
// header pill with the minutes left, the sidebar and Home badges, and Stop ends it. A token is saved, never shown
// again, and cleared. Keyboard-only, axe, and screenshots in Graphite and Graphite Light to test-results/.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';

async function openSites(
  page: Page,
  scenario = 'sites',
  settings: Record<string, unknown> = {},
): Promise<void> {
  await openApp(page, app, { scenario, settings });
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await expect(page.getByTestId('sites.header')).toBeVisible();
}

async function openDialog(page: Page): Promise<void> {
  await siteMenu(page, 'share');
  await expect(page.getByTestId('sites.share.dialog')).toBeVisible();
}

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

/** The QR code's dark modules, as uqr's matrix: each <rect data-module> at (x, y) inside the 4-module quiet zone. */
async function drawn(page: Page): Promise<boolean[][]> {
  const qr = page.getByTestId('sites.share.qr');
  const size = Number(await qr.getAttribute('data-size'));
  const cells = await qr
    .locator('rect[data-module]')
    .evaluateAll((rects) =>
      rects.map((rect) => [Number(rect.getAttribute('x')), Number(rect.getAttribute('y'))]),
    );
  const matrix = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  for (const [x, y] of cells) matrix[y! - 4]![x! - 4] = true;
  return matrix;
}

test('defaults to 60 minutes with the key on, warns when it is off, and about Vite; a tunnel says it is public', async ({
  page,
}) => {
  await openSites(page);
  await openDialog(page);
  await expect(page.getByTestId('sites.share.minutes.60')).toHaveAttribute('data-state', 'checked');
  await expect(page.getByTestId('sites.share.requireKey')).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('sites.share.recordVisitors')).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByTestId('sites.share.viteWarning')).toBeVisible();
  await expect(page.getByTestId('sites.share.keyOffWarning')).toHaveCount(0);
  await page.getByTestId('sites.share.requireKey').click();
  await expect(page.getByTestId('sites.share.keyOffWarning')).toBeVisible();

  await page.getByTestId('sites.share.kind.expose').click();
  await expect(page.getByTestId('sites.share.publicWarning')).toBeVisible();
  await expect(page.getByTestId('sites.share.dialog')).toContainText('127.0.0.1:4040');
  await expect(page.getByTestId('sites.share.dialog')).toContainText('WebSockets');
});

test('a LAN share names the interface, starts only on Share and confirmation, and its QR code is the URL', async ({
  page,
}) => {
  await openSites(page);
  await openDialog(page);
  await page.getByTestId('sites.share.kind.lan').click();
  await expect(page.getByTestId('sites.share.address')).toContainText('192.168.1.20 (en0)');
  await expect(page.getByTestId('sites.header.sharedPill')).toHaveCount(0);
  // Hunt 7 S5: nothing about cloudflared while LAN is chosen.
  await expect(page.getByTestId('sites.share.cloudflaredNote')).toHaveCount(0);

  await page.getByTestId('sites.share.start').click();
  // Hunt 7 S4: it asks about sharing, with a neutral button, never "Confirm: Deploy".
  const confirm = page.getByTestId('projects.confirm');
  await expect(confirm).toContainText('Confirm: Share shop');
  await expect(confirm).not.toContainText('Deploy');
  await expect(page.getByTestId('projects.confirm.run')).toHaveText('Share shop');
  await expect(page.getByTestId('projects.confirm.run')).not.toHaveAttribute('data-variant', 'destructive');
  await page.getByTestId('projects.confirm.run').click();

  const url = page.getByTestId('sites.share.url');
  await expect(url).toContainText('?share-key=', { timeout: 15_000 });
  const text = (await url.textContent())!.trim();
  expect(text).toMatch(/^http:\/\/192\.168\.1\.20:\d+\/\?share-key=[0-9a-f]{32}$/);
  expect(await drawn(page)).toEqual(encode(text, { ecc: 'M', border: 0 }).data);
  await expect(page.getByTestId('sites.header.sharedPill')).toContainText('min left');
});

test('a shared site shows the pill and the sidebar badge, and Stop ends it', async ({ page }) => {
  await openApp(page, app, { scenario: 'sites-shared', home: true });
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await expect(page.getByTestId(`sites.sidebar.shared.${SHOP}`)).toBeVisible();
  await expect(page.getByTestId('sites.header.sharedPill')).toContainText(/\d+ min left/);

  await page.getByTestId('sites.header.sharedPill').click();
  await expect(page.getByTestId('sites.share.url')).toContainText('trycloudflare.com');
  await expect(page.getByTestId('sites.share.qr')).toBeVisible();
  await page.getByTestId('sites.share.stop').click();

  await expect(page.getByTestId('sites.header.sharedPill')).toHaveCount(0);
  await expect(page.getByTestId(`sites.sidebar.shared.${SHOP}`)).toHaveCount(0);
  // The dialog stays open on the stopped share; Share… is back in the ··· menu.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.share.dialog')).toBeHidden();
  await openSiteMenu(page);
  await expect(page.getByTestId('sites.header.share')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a tunnel token is saved, never shown again, and cleared', async ({ page }) => {
  await openSites(page);
  await openDialog(page);
  await page.getByTestId('sites.share.kind.ngrok').click();
  // A missing token is said once, under its field.
  await expect(page.getByTestId('sites.share.token.ngrok.state')).toContainText('No token saved');
  await expect(page.getByTestId('sites.share.blocked')).toHaveCount(0);
  const field = page.getByTestId('sites.share.token.ngrok');
  await field.fill('2abcDEFtoken-DISTINCT');
  await page.getByTestId('sites.share.token.ngrok.save').click();

  await expect(page.getByTestId('sites.share.token.ngrok.state')).toContainText('never shown again');
  await expect(field).toHaveValue('');
  await expect(page.getByTestId('sites.share.dialog')).not.toContainText('DISTINCT');
  await page.getByTestId('sites.share.token.ngrok.clear').click();
  // Delete asks first (UI clarity audit 2, item 1).
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(page.getByTestId('sites.share.token.ngrok.state')).toContainText('No token saved');
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page);
  await siteMenu(page, 'share');
  await expect(page.getByTestId('sites.share.dialog')).toBeVisible();
  // LAN is the default way.
  await expect(page.getByTestId('sites.share.kind.lan')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('sites.share.recordVisitors').focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('sites.share.recordVisitors')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('sites.share.start').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('projects.confirm.run').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.share.recording')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('sites.share.stop').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.header.sharedPill')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.share.dialog')).toBeHidden();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, 'sites', { 'appearance.theme': kind, [pick]: theme });
    await openDialog(page);
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-share-${theme}.png`) });
    await page.keyboard.press('Escape');
    await openSites(page, 'sites-shared', { 'appearance.theme': kind, [pick]: theme });
    await page.getByTestId('sites.header.sharedPill').click();
    await expect(page.getByTestId('sites.share.qr')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-share-live-${theme}.png`) });
  });
}
