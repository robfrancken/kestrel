import type { Page } from 'playwright';

import { chooseNoProject, chooseShop, framed, settle, stepUntil, type Scene } from './harness.ts';

// The sites applet (the sites/ pages). Every scene starts on the mock's `sites` scenario, as
// packages/app/test/browser/sites*.spec.ts do: shop is shop's running Laravel site (a web, vite and queue process),
// blog a stopped plain-PHP site, api a Laravel site with no vendor/ that crash-loops, and feature-x shop's branch site.

const SHOP = '0191f0a0-0000-7000-8000-00000000e001';
const API = '0191f0a0-0000-7000-8000-00000000e003';
const FEATURE_X = '0191f0a0-0000-7000-8000-00000000e004';

/** Where the paused-clock scenes stop the clock: after the 09:30 start, even when the first load is slow. */
const PAUSE_AT = new Date('2026-10-14T09:41:00Z');

/** The request lines shop's web process writes in the Logs picture. */
const LOG_REQUESTS = 6;

/**
 * Shows the sites applet, with shop · Local as the window's Project when asked. The toasts are hidden: api's crashes
 * notify at times of their own ("api's worker exited"), and no picture here is about a toast.
 */
async function openSites(page: Page, project = false): Promise<void> {
  await page.addStyleTag({ content: '[data-sonner-toaster] { display: none !important; }' });
  if (project) {
    await chooseShop(page);
    await page.getByTestId('projects.environment.name').filter({ hasText: 'Local' }).waitFor();
  }
  await page.getByTestId('shell.switcher.sites').click();
  await page.getByTestId('sites.sidebar').waitFor();
}

/** Shows a site from the sidebar, in its Project (UI-19): shop and feature-x are shop's, api and blog in none. */
async function showSite(page: Page, id: string, name: string): Promise<void> {
  if (id === SHOP || id === FEATURE_X) await chooseShop(page);
  else await chooseNoProject(page);
  await page.getByTestId(`sites.sidebar.site.${id}`).click();
  await page
    .getByTestId('sites.header.name')
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .waitFor();
}

/** shop · Local, shop running on its site page, with its checks counted. */
async function showShop(page: Page): Promise<void> {
  await openSites(page, true);
  await page.getByTestId('sites.header.state').filter({ hasText: 'Running' }).waitFor();
  await page.getByTestId('sites.overview.checks').waitFor();
}

/** Opens a tab of the site's details, from the site page's "Logs, requests and details". */
async function showTab(page: Page, tab: string, ready: string): Promise<void> {
  if (!(await page.getByTestId('sites.tabs.logs').isVisible())) {
    await page.getByTestId('sites.overview.details').click();
  }
  await page.getByTestId(`sites.tabs.${tab}`).click();
  await page.getByTestId(ready).first().waitFor();
}

/** Picks an item of the site's ··· menu. */
async function siteMenu(page: Page, item: string): Promise<void> {
  await page.getByTestId('sites.header.more').click();
  await page.getByTestId(`sites.header.${item}`).click();
}

export const SCENES: Scene[] = [
  // The Overview (sites/index.md), the applet's primary shot: the whole window.
  {
    name: 'sites-overview',
    scenario: 'sites',
    async run(page) {
      await showShop(page);
      await settle(page);
    },
  },

  // Adding a site (sites/adding.md): shop's folder, typed in, as a browser asks for it.
  framed(['sites.add.dialog'], {
    name: 'sites-add',
    scenario: 'sites',
    lightOnly: true,
    async run(page) {
      await openSites(page);
      await page.getByTestId('sites.sidebar.add').click();
      await page.getByTestId('sites.add.chooseFolder').click();
      await page.getByTestId('shell.dialog.input').fill('/Users/dev/Code/shop');
      await page.getByTestId('shell.dialog.confirm').click();
      await page.getByTestId('sites.add.process.web').waitFor();
      await page.getByTestId('shell.dialog.input').waitFor({ state: 'detached' });
      await settle(page);
    },
  }),
  framed(
    [`sites.site.${SHOP}`],
    {
      name: 'sites-settings',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await showShop(page);
        await showTab(page, 'settings', 'sites.settings.php');
        await settle(page);
      },
    },
    0,
  ),

  // Running a site (sites/running.md): the header and the site page under it.
  framed(
    ['sites.header', 'sites.overview'],
    {
      name: 'sites-running',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await showShop(page);
        await settle(page);
      },
    },
    0,
  ),
  // The web process's log, on a paused clock: emptied, then shop restarted, so the same lines show on every run.
  framed(
    [`sites.site.${SHOP}`],
    {
      name: 'sites-logs',
      scenario: 'sites',
      lightOnly: true,
      liveClock: true,
      async run(page) {
        await showShop(page);
        await page.clock.pauseAt(PAUSE_AT);
        await showTab(page, 'logs', 'sites.logs.view');
        const view = page.getByTestId('sites.logs.view');
        const lines = view.locator('[data-log-line]');
        await stepUntil(lines.filter({ hasText: 'GET /' }).first());
        await page.getByTestId('sites.logs.clear').click();
        await stepUntil(page.getByTestId('shell.dialog.confirm'));
        await page.getByTestId('shell.dialog.confirm').click();
        await stepUntil(page.getByTestId('sites.logs.empty'));
        await siteMenu(page, 'restart');
        await stepUntil(lines.filter({ hasText: '127.0.0.1:' }).nth(LOG_REQUESTS - 1));
        await settle(page);
      },
    },
    0,
  ),

  // The recipe (sites/recipe.md).
  framed(
    [`sites.site.${SHOP}`],
    {
      name: 'sites-recipe',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await showShop(page);
        await showTab(page, 'recipe', 'sites.recipe.approval');
        await settle(page);
      },
    },
    0,
  ),

  // Runtimes (sites/php-and-node.md): Node.js 24 part-way through its download, on a paused clock.
  framed(
    ['sites.runtimes.panel'],
    {
      name: 'sites-runtimes',
      scenario: 'sites',
      lightOnly: true,
      liveClock: true,
      async run(page) {
        await openSites(page);
        // UI-12 item 5: the sidebar's ··· menu holds Runtimes, Native services and System integration.
        await page.getByTestId('sites.sidebar.more').click();
        await page.getByTestId('sites.runtimes.open').click();
        await page.getByTestId('sites.runtimes.row.php-8.5.8.install').waitFor();
        await page.getByTestId('sites.runtimes.row.node-24.11.0.install').click();
        await page.getByTestId('sites.runtimes.confirm.dialog').waitFor();
        await page.clock.pauseAt(PAUSE_AT);
        await page.getByTestId('sites.runtimes.confirm').click();
        await page.clock.runFor(50);
        await stepUntil(page.getByTestId('sites.runtimes.row.node-24.11.0.progress'));
        await page.getByTestId('sites.runtimes.confirm.dialog').waitFor({ state: 'detached' });
        await settle(page);
      },
    },
    0,
  ),

  // Parity (sites/parity.md): shop compared with production.
  framed(
    ['sites.parity.view'],
    {
      name: 'sites-parity',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await openSites(page);
        await showSite(page, SHOP, 'shop');
        await siteMenu(page, 'compare');
        await page.getByTestId('sites.parity.refresh').click();
        await page.getByTestId('sites.parity.php').waitFor();
        await page.getByTestId('sites.parity.env.STRIPE_KEY').waitFor();
        await settle(page);
      },
    },
    0,
  ),

  // .test names and HTTPS (sites/test-and-https.md): the System integration panel, everything off.
  framed(
    ['sites.system.panel'],
    {
      name: 'sites-system',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await openSites(page);
        // UI-12 item 5: the sidebar's ··· menu holds Runtimes, Native services and System integration.
        await page.getByTestId('sites.sidebar.more').click();
        await page.getByTestId('sites.system.open').click();
        await page.getByTestId('sites.system.testNames.state').waitFor();
        await page.getByTestId('sites.system.lowPorts.preview').waitFor();
        await settle(page);
      },
    },
    0,
  ),

  // Run branch (sites/branches.md): the plan for feature-y, which has no site yet (feature-x has one).
  framed(['sites.branch.dialog'], {
    name: 'sites-branch',
    scenario: 'sites',
    lightOnly: true,
    async run(page) {
      await showShop(page);
      await siteMenu(page, 'runBranch');
      await page.getByTestId('sites.branch.branch').fill('feature-y');
      await page.getByTestId('sites.branch.opensAt').filter({ hasText: 'feature-y' }).waitFor();
      await settle(page);
    },
  }),

  // Simple mode (sites/simple-mode.md): api, whose vendor/ is missing, once its crash loop has ended.
  framed(
    ['sites.simple'],
    {
      name: 'sites-simple',
      scenario: 'sites',
      lightOnly: true,
      settings: { 'sites.simpleMode': true },
      async run(page) {
        // api is in no Project (UI-19); simple mode shows no header, so this clicks its row.
        await openSites(page);
        await chooseNoProject(page);
        await page.getByTestId(`sites.sidebar.site.${API}`).click();
        await page.getByTestId('sites.simple').filter({ hasText: 'Crashed' }).waitFor();
        await page.getByTestId('sites.simple.problem').filter({ hasText: 'vendor/' }).waitFor();
        await page.getByTestId('sites.simple.fix').waitFor();
        await settle(page);
      },
    },
    0,
  ),

  // Requests (sites/requests.md): the app side recorded, the order list picked, on its Queries tab.
  framed(
    [`sites.site.${SHOP}`],
    {
      name: 'sites-requests',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await showShop(page);
        await showTab(page, 'requests', 'sites.requests.list');
        await page.getByTestId('sites.requests.recordApp').click();
        await page.getByTestId('sites.requests.recordApp.confirm').click();
        await page.getByTestId('sites.requests.modeFull').waitFor();
        // Newest first: the order list the app side recorded, with its queries.
        await page.locator('[data-testid^="sites.requests.row."][data-path="/orders"]').first().click();
        await page.getByTestId('sites.requests.detail.tab.queries').click();
        await page.getByTestId('sites.requests.query.2.origin').waitFor();
        await settle(page);
      },
    },
    0,
  ),

  // Services (sites/services.md): shop's Compose services, all started.
  framed(
    [`sites.site.${SHOP}`],
    {
      name: 'sites-services',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await showShop(page);
        await showTab(page, 'services', 'sites.services.runtime');
        await page.getByTestId('sites.services.startAll').click();
        for (const name of ['mysql', 'redis', 'mailpit'])
          await page.getByTestId(`sites.services.${name}`).filter({ hasText: 'Running' }).waitFor();
        await settle(page);
      },
    },
    0,
  ),
  // The Native services panel, with Mailpit installed and started.
  framed(
    ['sites.native.panel'],
    {
      name: 'sites-native',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await openSites(page);
        // UI-12 item 5: the sidebar's ··· menu holds Runtimes, Native services and System integration.
        await page.getByTestId('sites.sidebar.more').click();
        await page.getByTestId('sites.native.open').click();
        await page.getByTestId('sites.native.postgres-18.state').waitFor();
        await page.getByTestId('sites.native.mailpit-1.install').click();
        await page.getByTestId('sites.runtimes.confirm').click();
        await page.getByTestId('sites.native.mailpit-1.start').click();
        await page.getByTestId('sites.native.mailpit-1.unread').filter({ hasText: 'unread' }).waitFor();
        await settle(page);
      },
    },
    0,
  ),

  // Sharing (sites/sharing.md): shop shared on this network. The mock's share key comes from the pinned clock.
  framed(['sites.share.dialog'], {
    name: 'sites-share',
    scenario: 'sites',
    lightOnly: true,
    async run(page) {
      await openSites(page);
      await showSite(page, SHOP, 'shop');
      await siteMenu(page, 'share');
      await page.getByTestId('sites.share.kind.lan').click();
      await page.getByTestId('sites.share.start').click();
      await page.getByTestId('projects.confirm.run').click();
      await page.getByTestId('sites.share.url').filter({ hasText: '?share-key=' }).waitFor();
      await page.getByTestId('sites.share.qr').waitFor();
      await page.getByTestId('sites.share.stop').waitFor();
      await settle(page);
    },
  }),

  // A branch site's snapshots (sites/snapshots.md): feature-x's database, after seeding and before a migration.
  framed(
    ['sites.header.name', 'sites.snapshots'],
    {
      name: 'sites-snapshots',
      scenario: 'sites',
      lightOnly: true,
      async run(page) {
        await openSites(page, true);
        await showSite(page, FEATURE_X, 'feature-x');
        await showTab(page, 'snapshots', 'sites.snapshots.0191f0a0-0000-7000-8000-00000000f001');
        await page.getByTestId('sites.snapshots.0191f0a0-0000-7000-8000-00000000f002').waitFor();
        await settle(page);
      },
    },
    16,
  ),
];
