import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, settingsEntry, test, type MockApp } from './_harness';

// Review Phase 3 plan §3.1.1 (PR 10, REVIEW-18) on the mock's `review` scenario: #128 tested at a URL, opened in a
// review window (the mock opens none, but keeps its state); the strip's address, a host it may not reach, the blocked
// hosts allowed for the window and always for acme/shop (then removed in Settings → Review window hosts); a capture on
// the focused step, its badge, the viewer's Console and Network tabs, Copy and Delete; axe; and screenshots in Graphite
// and Graphite Light.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const REFUNDS = 'refunds';
const TARGET = 'https://staging.acme.test/orders?page=2';

async function openWindow(
  page: Page,
  settings: Record<string, unknown> = {},
  target = TARGET,
): Promise<void> {
  await openApp(page, app, { scenario: 'review', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await page.getByTestId('review.pulls.item.128').click();
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
  await page.getByTestId('review.target.url').click();
  await page.getByTestId('review.target.urlInput').fill(target);
  await page.getByTestId('review.target.save').click();
  await page.getByTestId('review.target.openWindow').click();
  await expect(page.getByTestId('review.window.strip')).toBeVisible();
}

/** Captures for the refunds step, focused first, and waits for its badge. */
async function captureRefunds(page: Page): Promise<void> {
  await page.getByTestId(`review.step.${REFUNDS}.pass`).focus();
  await page.getByTestId('review.window.capture').click();
  await expect(page.getByTestId(`review.step.${REFUNDS}.capture`)).toContainText('console 2 · network 3');
}

test('opens #128 in a review window, goes where it may, and says which host to allow first', async ({
  page,
}) => {
  await openWindow(page);
  const address = page.getByTestId('review.window.address');
  await expect(address).toHaveValue('https://staging.acme.test/orders?page=…');
  await address.fill('https://staging.acme.test/refunds?id=7');
  await page.getByTestId('review.window.go').click();
  await expect(address).toHaveValue('https://staging.acme.test/refunds?id=…');
  await address.fill('https://elsewhere.example/');
  await address.press('Enter');
  await expect(page.getByTestId('review.window.notCovered')).toContainText('elsewhere.example');
  // Hunt 6 F5: the field shows the page still on screen, not the address that was refused.
  await expect(address).toHaveValue('https://staging.acme.test/refunds?id=…');
  await page.getByTestId('review.window.reload').click();
  await expect(page.getByTestId('review.window.notCovered')).toBeHidden();
  // Hunt 6 F4: the message itself allows the host for the window, then goes there.
  await address.fill('https://elsewhere.example/');
  await address.press('Enter');
  await page.getByTestId('review.window.notCovered.allow').click();
  await expect(page.getByTestId('review.window.notCovered')).toBeHidden();
  await expect(address).toHaveValue('https://elsewhere.example/');
});

// Hunt 6, design call 9: the address shows a whole local address, and File a finding never wraps on its own: beside the
// address where there's room, else on the next line with the badge, Screenshot and Close.
for (const width of [1200, 1440]) {
  test(`at ${width} px the strip shows a whole local address and keeps File a finding with Screenshot`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await openWindow(page, {}, 'http://127.0.0.1:47991/orders');
    const address = page.getByTestId('review.window.address');
    await expect(address).toHaveValue('http://127.0.0.1:47991/orders');
    expect(await address.evaluate((el: HTMLInputElement) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const top = async (testId: string) => Math.round((await page.getByTestId(testId).boundingBox())?.y ?? -1);
    const finding = await top('review.window.finding');
    expect(finding).toBe(await top('review.window.capture'));
    expect(finding).toBe(await top('review.window.close'));
  });
}

test('allows blocked hosts for the window and always for acme/shop, removed again in Settings', async ({
  page,
}) => {
  await openWindow(page);
  const blocked = page.getByTestId('review.window.blocked');
  await expect(blocked).toContainText('3');
  await blocked.click();
  await page.getByTestId('review.window.blocked.fonts.bunny.net:443.allow').click();
  await expect(blocked).toContainText('2');
  await page.getByTestId('review.window.blocked.js.stripe.com:443.remember').click();
  await expect(blocked).toContainText('1');

  await page.getByTestId('review.window.close').click();
  await expect(page.getByTestId('review.window.strip')).toBeHidden();
  await page.getByTestId('review.target.openWindow').click();
  // Remembered for the repository, js.stripe.com isn't blocked in the next window; fonts.bunny.net is again.
  await page.getByTestId('review.window.blocked').click();
  await expect(page.getByTestId('review.window.blocked.fonts.bunny.net:443')).toBeVisible();
  await expect(page.getByTestId('review.window.blocked.js.stripe.com:443')).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+Comma');
  await settingsEntry(page, 'reviewHosts').click();
  await expect(page.getByTestId('settings.section.reviewHosts')).toBeVisible();
  await page.getByTestId('review.settings.hosts.js.stripe.com:443.remove').click();
  await expect(page.getByTestId('review.settings.hosts.js.stripe.com:443.remove')).toHaveCount(0);
});

test('captures the focused step, and shows the capture as text with Copy and Delete', async ({ page }) => {
  await openWindow(page);
  await captureRefunds(page);
  await page.getByTestId(`review.step.${REFUNDS}.capture`).getByRole('button').first().click();
  const viewer = page.getByTestId('review.capture.viewer');
  await expect(viewer).toContainText("Uncaught TypeError: Cannot read properties of null (reading 'total')");
  await expect(viewer.locator('a')).toHaveCount(0);
  await page.getByTestId('review.capture.tab.network').click();
  await expect(viewer.locator('[data-blocked="true"]')).toContainText('googletagmanager');
  // The fake clipboard records what Copy writes: the tab's lines as text.
  await page.evaluate(() => {
    const copied: string[] = [];
    Object.assign(window, { copied });
    navigator.clipboard.writeText = (text) => Promise.resolve(void copied.push(text));
  });
  await page.getByTestId('review.capture.copy').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { copied: string[] }).copied.join('\n')))
    .toContain('POST\t500\thttps://staging.acme.test/refunds');
  await page.getByTestId('review.capture.remove').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(viewer).toBeHidden();
  await expect(page.getByTestId(`review.step.${REFUNDS}.capture`)).toHaveCount(0);
});

test('has no serious axe violations with the strip, the blocked hosts and the capture viewer open', async ({
  page,
}) => {
  await openWindow(page);
  await page.getByTestId('review.window.blocked').click();
  const serious = async (include: string): Promise<string[]> =>
    (await new AxeBuilder({ page }).include(include).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(await serious('[data-testid="review.window.strip"]')).toEqual([]);
  await captureRefunds(page);
  expect(await serious('[data-testid="review.checklist"]')).toEqual([]);
  await page.getByTestId(`review.step.${REFUNDS}.capture`).getByRole('button').first().click();
  await expect(page.getByTestId('review.capture.viewer')).toBeVisible();
  expect(await serious('[data-testid="review.capture.viewer"]')).toEqual([]);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pickTheme = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openWindow(page, { 'appearance.theme': kind, [pickTheme]: theme });
    await page.getByTestId('review.window.blocked').click();
    await captureRefunds(page);
    await page.screenshot({ path: testInfo.outputPath(`review-window-${theme}.png`) });
    await page.getByTestId(`review.step.${REFUNDS}.capture`).getByRole('button').first().click();
    await page.getByTestId('review.capture.tab.network').click();
    await expect(page.getByTestId('review.capture.viewer')).toContainText('googletagmanager');
    await page.screenshot({ path: testInfo.outputPath(`review-window-capture-${theme}.png`) });
  });
}
