import type { Page } from 'playwright';

import { blur, chooseShop, rest, type Scene } from './harness.ts';

// The deploy applet's Server page and its tabs (the deploy/ pages), on the mock's `deploy` scenario: shop-staging,
// shop · staging's Server, with a site and its certificate, a queue worker, MySQL and Redis, ufw with three rules, a
// nightly backup and its heartbeat, and two jobs in Activity.

const SHOP_STAGING_SERVER = '0191f0a0-0000-7000-8000-00000000c002';

// The Server page right of the applet's 260 px sidebar, below the title bar (as code.ts's TOOLBAR), with a height per
// tab; and Review changes, a sheet 768 px wide and 85 % of the window's height at most, centred.
const PAGE = { x: 318, y: 44, width: 962 };
const SHEET = { x: 256, y: 60, width: 768, height: 680 };

/** Opens shop-staging's Server page from the deploy applet's sidebar, at a tab other than the Overview if one is given. */
async function showServer(page: Page, tab?: string): Promise<void> {
  await chooseShop(page, 'staging');
  await page.getByTestId('shell.switcher.deploy').click();
  await page.getByTestId('deploy.workbench').waitFor();
  await page.getByTestId(`deploy.sidebar.server.${SHOP_STAGING_SERVER}`).click();
  await page.getByTestId('deploy.server.overview.os').waitFor();
  if (tab) await page.getByTestId(`deploy.server.tabs.${tab}`).click();
}

/** Rests the pointer and drops the focus: the last step of every scene. */
async function settle(page: Page): Promise<void> {
  await blur(page);
  await rest(page);
}

/** One scene per Server tab, named deploy-<tab> and clipped to the page's top `height` px, taken once `ready` shows. */
function tabScene(name: string, height: number, ready: string, then?: (page: Page) => Promise<void>): Scene {
  return {
    name: `deploy-${name}`,
    scenario: 'deploy',
    lightOnly: true,
    clip: { ...PAGE, height },
    async run(page) {
      await showServer(page, name);
      await then?.(page);
      await page.getByTestId(ready).first().waitFor();
      await settle(page);
    },
  };
}

export const SCENES: Scene[] = [
  // The Server page (deploy/servers.md).
  {
    name: 'deploy-server',
    scenario: 'deploy',
    lightOnly: true,
    async run(page) {
      await showServer(page);
      await page.getByTestId('deploy.server.overview.tools').waitFor();
      await settle(page);
    },
  },
  {
    name: 'deploy-changes',
    scenario: 'deploy',
    lightOnly: true,
    clip: SHEET,
    async run(page) {
      await showServer(page, 'sites');
      await page.getByTestId('deploy.server.site.staging').waitFor();
      // Apply on the nginx file someone edited on the server: Review changes, with the file's diff open.
      await page
        .locator('li[data-testid^="deploy.server.drift."]')
        .filter({ hasText: 'Edited on the server' })
        .locator('[data-testid$=".apply"]')
        .click();
      await page.getByTestId('deploy.changes.operation.0').click();
      await page.getByTestId('deploy.changes.diff').waitFor();
      await settle(page);
    },
  },
  {
    name: 'deploy-job',
    scenario: 'deploy',
    lightOnly: true,
    clip: { ...PAGE, height: 520 },
    async run(page) {
      await showServer(page, 'activity');
      await page.getByTestId('deploy.job.row.job_seed_site_1').click();
      await page.getByTestId('deploy.job.steps').waitFor();
      await settle(page);
    },
  },

  // Sites and certificates (deploy/sites.md).
  tabScene('sites', 600, 'deploy.server.site.staging'),
  {
    name: 'deploy-tls',
    scenario: 'deploy',
    lightOnly: true,
    clip: SHEET,
    async run(page) {
      await showServer(page, 'sites');
      await page.getByTestId('deploy.server.site.staging').waitFor();
      // shop-staging has a certificate already: remove it, so the site can be issued one.
      await page.getByTestId('deploy.server.site.staging.tls').click();
      await page.getByTestId('shell.dialog.confirm').click();
      await page.getByTestId('deploy.changes.apply').click();
      await page.getByTestId('projects.confirm.run').click();
      await page.getByTestId('deploy.job.state').getByText('Succeeded').waitFor();
      await page.getByTestId('deploy.server.tabs.sites').click();
      await page.getByTestId('deploy.server.site.staging.email').fill('ops@example.com');
      await page.getByTestId('deploy.server.site.staging.tls').click();
      await page.getByTestId('deploy.changes.request').waitFor();
      await settle(page);
    },
  },

  // The other tabs (deploy/heartbeats.md, audit.md, backups.md, firewall.md, workers-and-cron.md, services.md).
  tabScene('heartbeats', 360, 'deploy.server.heartbeats.shop'),
  tabScene('audit', 732, 'deploy.audit.updates', async (page) => {
    await page.getByTestId('deploy.audit.run').click();
  }),
  tabScene('backups', 520, 'deploy.server.backups.shop'),
  tabScene('firewall', 480, 'deploy.server.firewall.rule.0.port'),
  tabScene('workers', 420, 'deploy.server.workers.staging.restart'),
  tabScene('services', 420, 'deploy.server.service.mysql.restart'),
];
