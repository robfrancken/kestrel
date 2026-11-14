import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Monitor applet design §5 and §6 (WP 16.7, 16.15): the monitor applet on the mock's `monitor` scenario (web-1 needs a
// reboot and has 4 security updates waiting, staging-1's shop-queue is down, db-1 is healthy) and `monitor-empty` (the
// same servers saved, none watched). The overview, each tab of a server's page, an alert's page, the keyboard walk, the
// empty state, the Settings page, Phase 2's Security tab with its opt-in and a finding's sheet, Phase 3's upkeep (a plan
// behind the typed gate, a reboot followed to its check) and the watcher's write-only channels, axe in light and dark,
// and screenshots in Graphite and Graphite Light.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const WEB_1 = '0191f0a0-0000-7000-8000-00000000c301';
const STAGING_1 = '0191f0a0-0000-7000-8000-00000000c303';

async function openMonitor(
  page: Page,
  options: { scenario?: 'monitor' | 'monitor-empty'; settings?: Record<string, unknown> } = {},
): Promise<void> {
  await openApp(page, app, { scenario: options.scenario ?? 'monitor', settings: options.settings ?? {} });
  await page.getByTestId('shell.switcher.monitor').click();
  await expect(page.getByTestId('monitor.view')).toBeVisible();
}

const serious = async (page: Page, include: string): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).include(include).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('the overview: servers by environment, the tiles, the strip and Needs you, with no axe violation in light or dark', async ({
  page,
}) => {
  await openMonitor(page);
  await expect(page.getByTestId('monitor.overview.status')).toHaveText('3 servers watched · 2 need you');
  await expect(page.getByTestId(`monitor.overview.server.${WEB_1}.state`)).toHaveText('Needs you');
  await expect(page.getByTestId(`monitor.overview.server.${STAGING_1}.state`)).toHaveText('Problem');
  await expect(page.getByTestId('monitor.overview.tile.updates')).toContainText('oldest 5 days');
  await expect(page.getByTestId('monitor.overview.tile.errors')).toContainText('128');
  await expect(page.getByTestId('monitor.overview.notice')).toContainText(
    'staging-1: shop-queue is down since',
  );
  await expect(page.locator('[data-testid^="monitor.overview.alert."]')).toHaveCount(3);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await serious(page, '[data-testid="monitor.view"]')).toEqual([]);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await serious(page, '[data-testid="monitor.view"]')).toEqual([]);
});

test('a server’s page: Health, Services, Logs, Errors and Updates, each without an axe violation', async ({
  page,
}) => {
  await openMonitor(page);
  await page.getByTestId(`monitor.overview.server.${WEB_1}`).click();
  await expect(page.getByTestId('monitor.server.line')).toContainText('Ubuntu 24.04 · up 41 days · checked');
  await expect(page.getByTestId('monitor.server.notice')).toContainText(
    'A new kernel is installed. Reboot web-1 to load it.',
  );
  await expect(page.getByTestId('monitor.health.chart.cpu.busy')).toBeVisible();
  await expect(page.getByTestId('monitor.health')).toContainText('was closed');
  await page.getByTestId('monitor.health.range.7d').click();
  await page.getByTestId('monitor.health.showTable').click();
  await expect(page.getByTestId('monitor.health.table')).toBeVisible();
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);

  await page.getByTestId('monitor.server.tabs.services').click();
  await expect(page.getByTestId('monitor.services.row.nginx.service')).toContainText('Running');

  await page.getByTestId('monitor.server.tabs.logs').click();
  await expect(page.getByTestId('monitor.logs.source.mysql.blocked')).toHaveText('No access');
  await page.getByTestId('monitor.logs.search').fill('orders_reference');
  await expect(page.getByTestId('monitor.logs.entry.0')).toContainText('Duplicate entry');
  await page.getByTestId('monitor.logs.entry.0').click();
  await expect(page.getByTestId('monitor.logs.entry.0.detail')).toContainText('CheckoutController.php');
  await page.getByTestId('monitor.logs.live').click();
  await expect(page.getByTestId('monitor.logs.live')).toHaveAttribute('aria-pressed', 'true');
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);
  await page.getByTestId('monitor.logs.live').click();

  await page.getByTestId('monitor.server.tabs.errors').click();
  await expect(page.getByTestId('monitor.errors.group')).toBeVisible();
  await expect(page.getByTestId('monitor.server.tabs.errors.count')).toHaveText('4');
  await page.getByTestId('monitor.errors.resolve').click();
  await expect(page.getByTestId('monitor.server.tabs.errors.count')).toHaveText('3');
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);

  await page.getByTestId('monitor.server.tabs.updates').click();
  await expect(page.getByTestId('monitor.updates.command')).toHaveText(
    'sudo apt-get install --only-upgrade libssl3t64 openssl libcurl4t64 sudo',
  );
  await expect(page.getByTestId('monitor.updates.tile.kernel')).toContainText('Reboot to load');
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);

  await page.getByTestId('monitor.server.back').click();
  await expect(page.getByTestId('monitor.overview')).toBeVisible();
});

test('Needs you opens an alert’s page, which offers Snooze and shows what it is about', async ({ page }) => {
  await openMonitor(page);
  await page.locator('[data-testid^="monitor.overview.alert."]').filter({ hasText: 'Reboot needed' }).click();
  await expect(page.getByTestId('monitor.alert.page')).toContainText('linux-image-6.8.0-49-generic');
  await page.getByTestId('monitor.alert.snooze').click();
  await page.getByTestId('monitor.alert.snooze.day').click();
  await expect(page.getByTestId('monitor.alert.page')).toContainText('Snoozed');
  await page.getByTestId('monitor.alert.see').click();
  await expect(page.getByTestId('monitor.updates')).toBeVisible();
});

test('works from the keyboard: Watch a server, and a server row opens its page', async ({ page }) => {
  await openMonitor(page);
  await page.getByTestId('monitor.overview.watch').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('monitor.watch.dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('monitor.watch.dialog')).toBeHidden();
  await page.getByTestId(`monitor.overview.server.${STAGING_1}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('monitor.server.header')).toContainText('staging-1');
  await page.getByTestId('monitor.server.tabs.health').focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('monitor.services')).toBeVisible();
  await expect(page.getByTestId('monitor.services.row.supervisor:shop-queue')).toContainText('Failed');
});

test('with nothing watched, it lists the saved servers, and watching one runs its first check', async ({
  page,
}) => {
  await openMonitor(page, { scenario: 'monitor-empty' });
  await expect(page.getByTestId('monitor.empty.noneWatched')).toContainText('Pick a server to watch.');
  expect(await serious(page, '[data-testid="monitor.view"]')).toEqual([]);
  await page.getByTestId(`monitor.empty.noneWatched.watch.${WEB_1}`).click();
  await expect(page.getByTestId(`monitor.overview.server.${WEB_1}.state`)).toHaveText('Checking');
  await page.getByTestId(`monitor.overview.server.${WEB_1}`).click();
  await expect(page.getByTestId('monitor.server.line')).toContainText('checked', { timeout: 10_000 });
});

test('its Settings page: Checking, Notifications as sentences, Logs and Data', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMonitor(page);
  await page.getByTestId('monitor.overview.header.more').click();
  await page.getByTestId('monitor.overview.settings').click();
  await expect(page.getByTestId('settings.section.monitor')).toBeVisible();
  await expect(page.getByTestId('monitor.settings.rules.securityUpdates')).toContainText(
    'Tell me when security updates wait more than',
  );
  await page.getByTestId('monitor.settings.rules.disk.pct').fill('85');
  await page.getByTestId('monitor.settings.rules.disk.pct').press('Tab');
  await expect(page.getByTestId('monitor.settings.monitor.logs.accessLines')).toContainText('5xx errors');
  await expect(page.getByTestId('monitor.settings.deleteAll')).toBeVisible();
  // Opening a section tints it for a moment (no fade under reduced motion); axe reads the page once it has cleared.
  await expect(page.locator('#settings-section-monitor')).not.toHaveAttribute('data-highlighted', /.*/);
  expect(await serious(page, '[data-testid="settings.view"]')).toEqual([]);
});

test('the Security tab: the opt-in names each host first; turned on, the findings by layer, a finding’s sheet, hardening, end of life and certificates, with no axe violation in light or dark', async ({
  page,
}) => {
  await openMonitor(page);
  await page.getByTestId(`monitor.overview.server.${WEB_1}`).click();
  await page.getByTestId('monitor.server.tabs.security').click();
  await expect(page.getByTestId('monitor.security.optIn.what')).toContainText('api.osv.dev');
  await expect(page.getByTestId('monitor.security.optInCard')).toContainText('endoflife.date');
  await expect(page.getByTestId('monitor.hardening.row.publicPort')).toBeVisible();
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);

  await page.getByTestId('monitor.security.optIn').click();
  await expect(page.getByTestId(`monitor.vulns.row.${WEB_1}~openssl`)).toContainText('CVE-2026-0101');
  await expect(page.getByTestId('monitor.eol.row.php')).toBeVisible();
  await expect(page.getByTestId('monitor.certs.row.shop.example.com')).toContainText('Expires in 10 days');
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await serious(page, '[data-testid="monitor.server"]')).toEqual([]);

  await page.getByTestId('monitor.security.filter.backend').click();
  await expect(page.getByTestId(`monitor.vulns.row.${WEB_1}~openssl`)).toBeHidden();
  await page.getByTestId(`monitor.vulns.row.${WEB_1}~guzzle`).click();
  await expect(page.getByTestId('monitor.vulns.sheet')).toBeVisible();
  await expect(page.getByTestId('monitor.vulns.deploy')).toBeVisible();
  expect(await serious(page, '[data-testid="monitor.vulns.sheet"]')).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('monitor.vulns.sheet')).toBeHidden();
});

test('its Settings page’s Vulnerability data names each feed’s host and what it sends', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMonitor(page);
  await page.getByTestId('monitor.overview.header.more').click();
  await page.getByTestId('monitor.overview.settings').click();
  await expect(page.getByTestId('settings.section.monitor-vulns')).toBeVisible();
  await expect(page.getByTestId('monitor.settings.vulns')).toContainText('api.osv.dev');
  await expect(page.getByTestId('monitor.settings.vulns')).toContainText('endoflife.date');
  await page.getByTestId('monitor.settings.monitor.endOfLifeData').click();
  await expect(page.getByTestId('monitor.settings.feeds.endOfLife.refresh')).toBeEnabled();
  await expect(page.locator('#settings-section-monitor')).not.toHaveAttribute('data-highlighted', /.*/);
  expect(await serious(page, '[data-testid="settings.view"]')).toEqual([]);
});

/** Answers the core's confirm: on a typed rung (web-1 is production), the name its field asks for. */
async function confirmGate(page: Page): Promise<void> {
  await expect(page.getByTestId('projects.confirm')).toBeVisible();
  const typed = page.getByTestId('projects.confirm.typed');
  if ((await typed.count()) > 0) await typed.fill((await typed.getAttribute('placeholder')) ?? '');
  await page.getByTestId('projects.confirm.run').click();
}

test('upkeep: security updates as a plan behind the typed gate, then a reboot followed to its check, with no axe violation', async ({
  page,
}) => {
  // The theme's colours change at once: axe reads them only once they have.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMonitor(page);
  await page.getByTestId(`monitor.overview.server.${WEB_1}`).click();
  await page.getByTestId('monitor.server.tabs.updates').click();
  await page.getByTestId('monitor.updates.apply').click();
  await expect(page.getByTestId('monitor.updates.plan.package.openssl')).toContainText('3.0.13-0ubuntu3.5');
  await expect(page.getByTestId('monitor.updates.plan.change.rung')).toBeVisible();
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await serious(page, '[data-testid="monitor.updates.plan"]')).toEqual([]);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await serious(page, '[data-testid="monitor.updates.plan"]')).toEqual([]);
  await page.getByTestId('monitor.updates.plan.approve').click();
  await confirmGate(page);
  await expect(page.getByTestId('monitor.updates.plan.started')).toBeVisible();
  await page.getByTestId('monitor.updates.plan.close').click();

  await page.getByTestId('monitor.updates.reboot').click();
  await expect(page.getByTestId('monitor.reboot.plan.reboot')).toBeVisible();
  await page.getByTestId('monitor.reboot.plan.approve').click();
  await confirmGate(page);
  await expect(page.getByTestId('monitor.reboot.state')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('monitor.reboot.line')).toContainText('Back on kernel');
});

test('the watcher: a webhook kept write-only (its host shows, never the URL), installed as a plan; axe in light and dark', async ({
  page,
}) => {
  // The theme's colours change at once: axe reads them only once they have.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openMonitor(page);
  await page.getByTestId(`monitor.overview.server.${WEB_1}`).click();
  await page.getByTestId('monitor.server.header.more').click();
  await page.getByTestId('monitor.server.watcher').click();
  await expect(page.getByTestId('monitor.watcher.state')).toContainText('Not installed');
  await page.getByTestId('monitor.watcher.webhook.edit').click();
  await page
    .getByTestId('monitor.watcher.webhook.url')
    .fill('https://hooks.example.com/T000/B000/secret-token');
  await page.getByTestId('monitor.watcher.webhook.format.slack').click();
  await page.getByTestId('monitor.watcher.webhook.save').click();
  await expect(page.getByTestId('monitor.watcher.webhook.state')).toContainText('hooks.example.com');
  await expect(page.getByTestId('monitor.watcher.sheet')).not.toContainText('secret-token');
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await serious(page, '[data-testid="monitor.watcher.sheet"]')).toEqual([]);
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await serious(page, '[data-testid="monitor.watcher.sheet"]')).toEqual([]);
  await page.getByTestId('monitor.watcher.install').click();
  await page.getByTestId('monitor.watcher.plan.approve').click();
  await confirmGate(page);
  await expect(page.getByTestId('monitor.watcher.plan.started')).toBeVisible();
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openMonitor(page, {
      settings: {
        'appearance.theme': kind,
        [pick]: theme,
        'monitor.vulnerabilityData': true,
        'monitor.endOfLifeData': true,
      },
    });
    await expect(page.getByTestId('monitor.overview.tile.updates')).toContainText('oldest 5 days');
    await page.screenshot({ path: testInfo.outputPath(`monitor-overview-${theme}.png`) });
    await page.getByTestId(`monitor.overview.server.${WEB_1}`).click();
    await expect(page.getByTestId('monitor.health.chart.cpu.busy')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`monitor-health-${theme}.png`) });
    await page.getByTestId('monitor.server.tabs.errors').click();
    await expect(page.getByTestId('monitor.errors.group')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`monitor-errors-${theme}.png`) });
    await page.getByTestId('monitor.server.tabs.security').click();
    await expect(page.getByTestId(`monitor.vulns.row.${WEB_1}~openssl`)).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`monitor-security-${theme}.png`) });
    await page.getByTestId('monitor.server.tabs.updates').click();
    await page.getByTestId('monitor.updates.apply').click();
    await expect(page.getByTestId('monitor.updates.plan.change.rung')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`monitor-plan-${theme}.png`) });
  });
}
