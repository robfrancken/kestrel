import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';
import type { Settings } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// WP 15.15a (deploy Phase 2 plan PR 14; DEPLOY-21, DEPLOY-22): the Server page on the mock's `deploy` scenario. The
// sidebar's Servers open it; the Overview reads the probe and refreshes it; a Server whose sudo asks for a password
// says what to add in every section; Activity lists the Server's jobs and opens one at its steps; a keyboard-only
// walk; axe in Graphite and Graphite Light × crisp and soft, with screenshots to test-results/ for the pull request.
// WP 15.15b (PR 15; DEPLOY-23 to DEPLOY-28): the sections. Drift's Apply and Keep live open Review changes, with the
// hand edit in the diff (Keep live's from the text the last job wrote); a firewall rule set that drops this machine's
// SSH session names the address and port; the TLS email is gone once the sheet closes, and Issue links Let's
// Encrypt's Subscriber Agreement; and the sheet, PHP and Services pass axe too.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const STAGING = '0191f0a0-0000-7000-8000-00000000c002';
const PROD = '0191f0a0-0000-7000-8000-00000000c001';

/** Opens the app on the `deploy` scenario with shop's staging active, and shows the applet. */
async function openDeploy(page: Page, settings: Partial<Settings> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'deploy', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('projects.environment.trigger').click();
  await page.getByTestId('projects.environment.staging').click();
  await page.getByTestId('shell.switcher.deploy').click();
  await expect(page.getByTestId('deploy.workbench')).toBeVisible();
}

async function openServer(page: Page, serverId: string): Promise<void> {
  await page.getByTestId(`deploy.sidebar.server.${serverId}`).click();
  await expect(page.getByTestId('deploy.server')).toBeVisible();
}

// The sidebar's Project switcher belongs to the projects feature, which its own specs check.
const serious = async (page: Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).exclude('[data-testid="projects.picker.trigger"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('the sidebar’s Servers open the Server page, whose Overview reads the probe', async ({ page }) => {
  await openDeploy(page);
  // The name in the row (board OrbEnv); its tooltip, the name then the SSH address (hunt 4, #13).
  await expect(page.getByTestId(`deploy.sidebar.server.${STAGING}`)).toHaveAttribute(
    'title',
    'shop-staging · deploy@staging.shop.example.com',
  );
  await openServer(page, STAGING);
  await expect(page.getByTestId(`deploy.sidebar.server.${STAGING}`)).toHaveAttribute('aria-current', 'true');
  await expect(page.getByTestId('deploy.server.name')).toHaveText('shop-staging');
  await expect(page.getByTestId('deploy.server.overview.os')).toHaveText('Ubuntu 24.04.1 LTS');
  await expect(page.getByTestId('deploy.server.overview.privilege')).toHaveText('Passwordless sudo');
  await expect(page.getByTestId('deploy.server.overview.services')).toContainText('mysql 8.0.39');
  await page.getByTestId('deploy.server.probe.refresh').click();
  await expect(page.getByTestId('deploy.server.probe.refresh')).toBeEnabled();
  await expect(page.getByTestId('deploy.server.overview.os')).toHaveText('Ubuntu 24.04.1 LTS');
  // An environment takes the page's place again.
  await page.getByTestId('deploy.sidebar.target.staging').click();
  await expect(page.getByTestId('deploy.target.staging')).toBeVisible();
  await expect(page.getByTestId('deploy.server')).toHaveCount(0);
});

// The dev run of 2026-11-18: wrapped onto two rows at 1280 wide, the server page's tabs ran under its panel, which took
// Activity's clicks. Each tab now ends above the panel.
test('the server page’s tabs, wrapped, sit above its panel', async ({ page }) => {
  await openDeploy(page);
  await openServer(page, STAGING);
  const panel = await page.locator('[role="tabpanel"][data-state="active"]').boundingBox();
  const tabs = await page.locator('[data-testid^="deploy.server.tabs."]').all();
  expect(tabs.length).toBeGreaterThan(1);
  for (const tab of tabs) {
    const box = await tab.boundingBox();
    const name = (await tab.getAttribute('data-testid')) ?? 'a server tab';
    expect(box!.y + box!.height, name).toBeLessThanOrEqual(panel!.y + 0.5);
  }
});

test('without passwordless sudo, each section says what to add and that nothing asks for a password', async ({
  page,
}) => {
  await openDeploy(page);
  await openServer(page, PROD);
  await expect(page.getByTestId('deploy.server.overview.privilege')).toHaveText('sudo asks for a password');
  await page.getByTestId('deploy.server.tabs.sites').click();
  const notice = page.getByTestId('deploy.server.sites.sudoRequired');
  await expect(notice).toContainText('Changes to shop-prod need root or passwordless sudo.');
  await expect(notice).toContainText('deploy ALL=(ALL) NOPASSWD: ALL');
  await expect(notice).toContainText('never asks for a sudo password');
  await page.getByTestId('deploy.server.tabs.firewall').click();
  await expect(page.getByTestId('deploy.server.firewall.sudoRequired')).toBeVisible();
  expect(await serious(page)).toEqual([]);
});

test('Activity lists the Server’s jobs and opens one at its steps', async ({ page }) => {
  await openDeploy(page);
  await openServer(page, STAGING);
  await page.getByTestId('deploy.server.tabs.activity').click();
  await expect(page.getByTestId('deploy.job.row.job_seed_workers_1')).toContainText('Reverted');
  await expect(page.getByTestId('deploy.job.row.job_seed_site_1')).toContainText('Succeeded');
  await page.getByTestId('deploy.job.row.job_seed_workers_1').click();
  await expect(page.getByTestId('deploy.job.step.validate')).toHaveAttribute('data-state', 'failed');
  await expect(page.getByTestId('deploy.job.failure')).toContainText('Failed at Validate');
  await expect(page.getByTestId('deploy.job.cancel')).toHaveCount(0);
  await page.getByTestId('deploy.job.back').click();
  await expect(page.getByTestId('deploy.job.row.job_seed_site_1')).toBeVisible();
});

test('works from the keyboard alone', async ({ page }) => {
  await openDeploy(page);
  await page.getByTestId(`deploy.sidebar.server.${STAGING}`).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.server.overview.os')).toBeVisible();
  // The sub-tabs are a tablist: arrows move between them.
  await page.getByTestId('deploy.server.tabs.overview').focus();
  await page.keyboard.press('End');
  await expect(page.getByTestId('deploy.server.tabs.activity')).toHaveAttribute('data-state', 'active');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('deploy.server.tabs.audit')).toHaveAttribute('data-state', 'active');
  await page.keyboard.press('ArrowRight');
  await page.getByTestId('deploy.job.row.job_seed_site_1').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.job.step.validate')).toHaveAttribute('data-state', 'ok');
  await page.getByTestId('deploy.job.back').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('deploy.job.row.job_seed_site_1')).toBeVisible();
});

/** The drift row of the file edited on the server: shop-staging's nginx file. */
const handEdited = (page: Page) =>
  page.locator('li[data-testid^="deploy.server.drift."]').filter({ hasText: 'Edited on the server' });

test('drift’s Apply and Keep live open Review changes, which shows the hand edit it replaces', async ({
  page,
}) => {
  await openDeploy(page);
  await openServer(page, STAGING);
  await page.getByTestId('deploy.server.tabs.sites').click();
  await expect(page.getByTestId('deploy.server.site.staging')).toContainText('staging.shop.example.com');
  await handEdited(page).locator('[data-testid$=".apply"]').click();
  await expect(page.getByTestId('deploy.changes.warning.handEditedOverwritten')).toBeVisible();
  await page.getByTestId('deploy.changes.operation.0').click();
  await expect(page.getByTestId('deploy.changes.diff')).toContainText('-    add_header X-Debug 1;');
  await page.getByTestId('deploy.changes.discard').click();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);
  await handEdited(page).locator('[data-testid$=".keepLive"]').click();
  await expect(page.getByTestId('deploy.changes.request')).toContainText('Keep live');
  // The edit itself, from the text the site's last job wrote: not only the header line.
  await expect(page.getByTestId('deploy.changes.handEdit.diff')).toContainText('+    add_header X-Debug 1;');
  await page.getByTestId('deploy.changes.discard').click();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);
});

test('a firewall rule set that drops this machine’s SSH session names the address and port', async ({
  page,
}) => {
  await openDeploy(page);
  await openServer(page, STAGING);
  await page.getByTestId('deploy.server.tabs.firewall').click();
  await expect(page.getByTestId('deploy.server.firewall.rule.0.port')).toHaveValue('22');
  await page.getByTestId('deploy.server.firewall.rule.0.remove').click();
  await page.getByTestId('deploy.server.firewall.apply').click();
  await expect(page.getByText(/203\.0\.113\.7 to port 22/)).toBeVisible();
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);
  await page.getByTestId('deploy.server.firewall.reset').click();
  await expect(page.getByTestId('deploy.server.firewall.rule.0.port')).toHaveValue('22');
});

test('the TLS email is gone once the sheet that shows it closes, and Issue links the agreement it accepts', async ({
  page,
}) => {
  await openDeploy(page);
  await openServer(page, STAGING);
  await page.getByTestId('deploy.server.tabs.sites').click();
  // shop-staging has a certificate: remove it first (it asks before the change set opens), so the site can be issued one.
  await page.getByTestId('deploy.server.site.staging.tls').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await page.getByTestId('deploy.changes.apply').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('deploy.job.state')).toHaveText('Succeeded', { timeout: 30_000 });
  await page.getByTestId('deploy.server.tabs.sites').click();
  // Issue accepts Let's Encrypt's Subscriber Agreement for the user, and links it (opened by the shell, not here).
  await expect(page.getByTestId('deploy.server.site.staging.terms')).toContainText('Subscriber Agreement');
  await page.evaluate(() => {
    window.open = (url) => {
      document.body.dataset['opened'] = String(url);
      return null;
    };
  });
  await page.getByTestId('deploy.server.site.staging.terms.open').click();
  await expect(page.locator('body')).toHaveAttribute('data-opened', 'https://letsencrypt.org/repository/');
  const email = page.getByTestId('deploy.server.site.staging.email');
  await email.fill('ops@example.com');
  await page.getByTestId('deploy.server.site.staging.tls').click();
  await expect(page.getByTestId('deploy.changes.request')).toContainText('TLS · issue');
  await expect(email).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('deploy.changes')).toHaveCount(0);
  await expect(email).toHaveValue('');
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  for (const shape of ['crisp', 'soft'] as const) {
    test(`axe and screenshots (${theme}, ${shape})`, async ({ page }, testInfo) => {
      // Every section, the sheet and a job, each through axe.
      test.slow();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      await openDeploy(page, { 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape });
      await openServer(page, STAGING);
      await expect(page.getByTestId('deploy.server.overview.os')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-server-overview-${theme}-${shape}.png`) });
      for (const tab of ['sites', 'php', 'services', 'workers', 'cron', 'firewall']) {
        await page.getByTestId(`deploy.server.tabs.${tab}`).click();
        await expect(page.getByTestId(`deploy.server.${tab}`)).toBeVisible();
        expect(await serious(page)).toEqual([]);
      }
      await page.getByTestId('deploy.server.tabs.sites').click();
      await handEdited(page).locator('[data-testid$=".apply"]').click();
      await page.getByTestId('deploy.changes.operation.0').click();
      await expect(page.getByTestId('deploy.changes.diff')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-server-changes-${theme}-${shape}.png`) });
      await page.getByTestId('deploy.changes.discard').click();
      await page.getByTestId('deploy.server.tabs.activity').click();
      await page.getByTestId('deploy.job.row.job_seed_workers_1').click();
      await expect(page.getByTestId('deploy.job.failure')).toBeVisible();
      expect(await serious(page)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`deploy-server-job-${theme}-${shape}.png`) });
    });
  }
}
