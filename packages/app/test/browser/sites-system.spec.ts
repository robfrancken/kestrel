import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { chooseProject, type MockApp, openApp, test } from './_harness';

// WP 13.16e (local sites Phase 3 plan §3.2, PR 9): the System integration panel on the mock's `sites` scenario, where
// `.test` names go through macOS's resolver file, the CA into the login keychain, and Linux's ports through a sysctl
// change with no way to ask for admin. Each row's preview shows the exact paths, contents and commands as text; Turn
// on and Undo go through it and the provision rung; trusting the CA names its root by SHA-256 and SHA-1; the ports row
// says it is system-wide; the manual path shows the script with Copy, then Check; and
// `sites-shared` serves shop at https://shop.test. Keyboard-only, axe, and screenshots in Graphite and Graphite Light
// to test-results/ for the pull request.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';

async function openSites(
  page: Page,
  options: { scenario?: string; settings?: Record<string, unknown> } = {},
): Promise<void> {
  await openApp(page, app, { scenario: options.scenario ?? 'sites', settings: options.settings ?? {} });
  await page.getByTestId('shell.switcher.sites').click();
  await expect(page.getByTestId('sites.sidebar')).toBeVisible();
}

async function openPanel(page: Page): Promise<void> {
  await page.getByTestId('sites.system.open').click();
  await expect(page.getByTestId('sites.system.panel')).toBeVisible();
  await expect(page.getByTestId('sites.system.testNames.state')).toBeVisible();
}

const row = (page: Page, kind: string) => page.getByTestId(`sites.system.${kind}`);
const step = (page: Page, n: number) => page.getByTestId(`sites.system.dialog.step.${n}`);

const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('each row’s preview shows the exact paths, contents and commands as text', async ({ page }) => {
  await openSites(page);
  await openPanel(page);
  for (const kind of ['testNames', 'caTrust', 'lowPorts'])
    await expect(row(page, kind)).toHaveAttribute('data-state', 'off');

  await page.getByTestId('sites.system.testNames.preview').click();
  await expect(step(page, 0)).toContainText('Write /etc/resolver/test');
  await expect(step(page, 0)).toContainText('as administrator');
  await expect(step(page, 0).locator('pre')).toContainText('nameserver 127.0.0.1');
  await expect(page.getByTestId('sites.system.dialog.confirm')).toHaveCount(0);
  await page.getByTestId('sites.system.dialog.cancel').click();

  await page.getByTestId('sites.system.caTrust.preview').click();
  await expect(step(page, 0).locator('pre')).toContainText('-----BEGIN CERTIFICATE-----');
  await expect(step(page, 1).locator('pre')).toContainText(
    'security add-trusted-cert -r trustRoot -p ssl -k',
  );
  // A path with a space is one quoted argument, not two.
  await expect(step(page, 1).locator('pre')).toContainText("'/Users/dev/Library/Application Support/");
  await expect(step(page, 1)).toContainText('as you');
  // The root by SHA-256, as the row shows it, and by SHA-1, as Windows' prompt shows the thumbprint.
  await expect(page.getByTestId('sites.system.dialog.certificate')).toContainText(
    'SHA-256 A3FD E666 10B6 DB6D, SHA-1 6DE99325 B192899E 40D24F34 67A0EF9E E860DC75',
  );
  await page.getByTestId('sites.system.dialog.cancel').click();

  await expect(page.getByTestId('sites.system.lowPorts.note.systemWide')).toContainText('every program');
  await page.getByTestId('sites.system.lowPorts.preview').click();
  await expect(page.getByTestId('sites.system.dialog.systemWide')).toContainText('every program');
  await expect(page.getByTestId('sites.system.dialog.lowPorts.script')).toContainText(
    'sysctl -w net.ipv4.ip_unprivileged_port_start=80',
  );
  // Text only: nothing in the dialog is markup from the core.
  await expect(
    page.getByTestId('sites.system.dialog').locator('pre a, pre b, pre img, pre script'),
  ).toHaveCount(0);
  expect(await serious(page)).toEqual([]);
});

test('Turn on, after its preview and the provision rung, then Undo', async ({ page }) => {
  await openSites(page);
  await openPanel(page);
  await page.getByTestId('sites.system.testNames.apply').click();
  await expect(step(page, 0)).toContainText('/etc/resolver/test');
  await page.getByTestId('sites.system.dialog.confirm').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(row(page, 'testNames')).toHaveAttribute('data-state', 'on');
  await expect(row(page, 'testNames')).toContainText('shop.test');
  await expect(page.getByTestId('sites.system.undoAll')).toBeVisible();

  await page.getByTestId('sites.system.testNames.undo').click();
  await expect(step(page, 0)).toContainText('Remove /etc/resolver/test');
  await page.getByTestId('sites.system.dialog.confirm').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(row(page, 'testNames')).toHaveAttribute('data-state', 'off');
  await expect(page.getByTestId('sites.system.undoAll')).toHaveCount(0);
});

test('where it can’t ask for admin, the script with Copy, then Check', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openSites(page);
  await openPanel(page);
  await page.getByTestId('sites.system.lowPorts.apply').click();
  await expect(page.getByTestId('sites.system.dialog.lowPorts.manual')).toContainText('sudo');
  await expect(page.getByTestId('sites.system.dialog.confirm')).toHaveCount(0);
  await page.getByTestId('sites.system.manual.copy').click();
  await expect(page.getByText('Script copied')).toBeVisible();
  await page.getByTestId('sites.system.dialog.cancel').click();
  await page.getByTestId('sites.system.lowPorts.check').click();
  await expect(row(page, 'lowPorts')).toHaveAttribute('data-state', 'on');
  await expect(page.getByTestId('sites.system.lowPorts.check')).toHaveCount(0);
});

test('a shared site with .test names and HTTPS on shows its https://shop.test URL', async ({ page }) => {
  await openSites(page, { scenario: 'sites-shared' });
  await chooseProject(page, SHOP_PROJECT);
  await page.getByTestId(`sites.sidebar.site.${SHOP}`).click();
  await expect(page.getByTestId('sites.header.url')).toHaveText(/^https:\/\/shop\.test(?::\d+)?$/);
});

test('works from the keyboard alone', async ({ page }) => {
  await openSites(page);
  await page.getByTestId('sites.system.open').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sites.system.panel')).toBeVisible();
  await page.getByTestId('sites.system.caTrust.apply').focus();
  await page.keyboard.press('Enter');
  await expect(step(page, 0)).toBeVisible();
  await page.getByTestId('sites.system.dialog.confirm').focus();
  await page.keyboard.press('Enter');
  await page.getByTestId('projects.confirm.run').focus();
  await page.keyboard.press('Enter');
  await expect(row(page, 'caTrust')).toHaveAttribute('data-state', 'on');
  await expect(page.getByTestId('sites.system.caTrust.note.handRemoval')).toContainText('won’t notice');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sites.system.panel')).toBeHidden();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`axe and screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSites(page, { settings: { 'appearance.theme': kind, [pick]: theme } });
    await openPanel(page);
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-system-${theme}.png`) });
    await page.getByTestId('sites.system.caTrust.apply').click();
    await expect(page.getByTestId('sites.system.dialog.certificate')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-system-preview-${theme}.png`) });
    await page.getByTestId('sites.system.dialog.cancel').click();
    await page.getByTestId('sites.system.lowPorts.apply').click();
    await expect(page.getByTestId('sites.system.dialog.lowPorts.manual')).toBeVisible();
    expect(await serious(page)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sites-system-manual-${theme}.png`) });
  });
}
