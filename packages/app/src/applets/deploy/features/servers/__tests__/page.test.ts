import { brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountServers,
  openServer,
  SAVED_SERVER_IDS,
  showTab,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 15.15a (deploy Phase 2 plan §3.3, §3.8, PR 14; DEPLOY-21, DEPLOY-22): the Server page against the mock's `deploy`
// scenario. The sidebar's Servers open it (deploy.openServer); its Overview reads the probe and refreshes it; a Server
// whose sudo asks for a password says what to add, and that nothing asks for one; Activity lists the Server's jobs, and
// a link opens one at its steps.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = SAVED_SERVER_IDS.shopStaging;
const PROD = SAVED_SERVER_IDS.shopProd;

async function showApplet(target: TestApp): Promise<void> {
  await target.shell.commands.execute('app.switchApplet', { appletId: 'deploy' });
  await waitFor('deploy.sidebar');
}

describe('the sidebar’s Servers', () => {
  it("lists the Project's Servers, and one opens its page in place of the environment", async () => {
    app = await mountServers();
    await showApplet(app);
    await waitFor(`deploy.sidebar.server.${STAGING}`);
    expect(textOf(`deploy.sidebar.server.${STAGING}`)).toContain('shop-staging');
    // UI design pass (board OrbEnv): the name in the row; its tooltip, the name then the SSH address (hunt 4, #13).
    expect(byTestId(`deploy.sidebar.server.${STAGING}`)?.getAttribute('title')).toBe(
      'shop-staging · deploy@staging.shop.example.com',
    );
    expect(byTestId(`deploy.sidebar.server.${PROD}`)).not.toBeNull();
    expect(byTestId(`deploy.sidebar.server.${SAVED_SERVER_IDS.web1}`)).not.toBeNull();

    await click(`deploy.sidebar.server.${STAGING}`);
    await waitFor('deploy.server');
    expect(textOf('deploy.server.name')).toBe('shop-staging');
    expect(byTestId(`deploy.sidebar.server.${STAGING}`)?.getAttribute('aria-current')).toBe('true');
    expect(byTestId('deploy.target.staging')).toBeNull();
    // The window keeps the page, as it keeps a run.
    expect(app.shell.workspace.applets['deploy']?.data).toMatchObject({ serverId: STAGING });

    await click('deploy.sidebar.target.staging');
    await waitFor('deploy.target.staging');
    expect(byTestId('deploy.server')).toBeNull();
    expect(byTestId(`deploy.sidebar.server.${STAGING}`)?.getAttribute('aria-current')).toBeNull();
  });

  // UI design pass principle 9 (UI-19): a Project is a workspace, so its sidebar lists only its Servers; under No
  // project the sidebar lists those in no Project, and the main area says deploys need a Project.
  it('lists only the Servers in no Project under No project', async () => {
    app = await mountServers();
    await showApplet(app);
    await waitFor(`deploy.sidebar.server.${STAGING}`);
    expect(byTestId(`deploy.sidebar.server.${SAVED_SERVER_IDS.fresh1}`)).toBeNull();
    app.shell.workspace.setActiveProject(null);
    await waitFor(`deploy.sidebar.server.${SAVED_SERVER_IDS.fresh1}`);
    expect(byTestId(`deploy.sidebar.server.${STAGING}`)).toBeNull();
    expect(byTestId('deploy.sidebar.section.project')).toBeNull();
    expect(await waitFor('deploy.empty.noProject.action')).not.toBeNull();
    await click(`deploy.sidebar.server.${SAVED_SERVER_IDS.fresh1}`);
    expect(await waitFor('deploy.server')).not.toBeNull();
  });

  it('deploy.openServer shows the deploy applet at the Server from anywhere', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(textOf('deploy.server.address')).toBe('deploy@staging.shop.example.com:22');
  });
});

describe('the Server page as drawn (UI design pass v2, board OrbServer)', () => {
  it('says the Server is reachable, offers Run checks, and opens the environment it serves', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await until(() => textOf('deploy.server.reach') === 'Reachable');
    expect(textOf('deploy.server.probe.refresh')).toBe('Run checks');
    expect(textOf('deploy.server.overview.card.nginx')).toContain('Installed');
    const serves = await waitFor('deploy.server.overview.serves');
    expect(serves.textContent).toContain('staging');
    await click('deploy.server.overview.open.staging');
    await waitFor('deploy.target.staging');
    expect(byTestId('deploy.server')).toBeNull();
  });

  it('opens an environment’s Backups and heartbeats from its ··· menu, with its figures, and goes back', async () => {
    app = await mountServers();
    await showApplet(app);
    await waitFor('deploy.target.staging');
    await click('deploy.toolbar.more');
    await click('deploy.toolbar.backups');
    await waitFor('deploy.server.backupsPage');
    expect(textOf('deploy.server.backupsPage.back')).toBe('Staging');
    await waitFor('deploy.server.backupsPage.stat.kept');
    // The last backup in the short form, so it fits its tile on one line; the full date is its title (UI polish).
    const last = byTestId('deploy.server.backupsPage.stat.last');
    const year = String(new Date().getFullYear());
    expect(last?.getAttribute('title')).toMatch(/\d{4}/);
    expect(last?.querySelector('[data-slot="stat-tile-value"]')?.textContent).not.toContain(year);
    expect(byTestId('deploy.server.backups')).not.toBeNull();
    expect(byTestId('deploy.server.heartbeats')).not.toBeNull();
    expect(byTestId('deploy.server.tabs.overview')).toBeNull();
    await click('deploy.server.backupsPage.back');
    await waitFor('deploy.target.staging');
    expect(byTestId('deploy.server')).toBeNull();
  });
});

describe('the Overview', () => {
  it('shows the read-only probe: OS, uptime, load, memory, disk, access, PHP and services', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await waitFor('deploy.server.overview.os');
    expect(textOf('deploy.server.overview.os')).toBe('Ubuntu 24.04.1 LTS');
    expect(textOf('deploy.server.overview.uptime')).toBe('14 days');
    expect(textOf('deploy.server.overview.load')).toBe('0.08 · 0.12 · 0.10');
    expect(textOf('deploy.server.overview.memory')).toBe('2.4 GB free of 3.8 GB');
    expect(textOf('deploy.server.overview.disk')).toBe('48.8 GB free of 76.3 GB');
    expect(textOf('deploy.server.overview.privilege')).toBe('Passwordless sudo');
    expect(textOf('deploy.server.overview.php')).toContain('PHP 8.3');
    expect(textOf('deploy.server.overview.php')).toContain('CLI default');
    expect(textOf('deploy.server.overview.services')).toContain('mysql 8.0.39');
    expect(textOf('deploy.server.overview.services')).toContain('redis 7.0.15');
    expect(textOf('deploy.server.overview.tools')).toContain('nginx 1.24.0');
  });

  it('probes again on Refresh', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await waitFor('deploy.server.overview.os');
    const probed = watchParams(app, 'deploy.servers.probe');
    await click('deploy.server.probe.refresh');
    await until(() => probed.length === 1);
    expect(probed).toEqual([{ serverId: STAGING }]);
  });
});

describe('without root or passwordless sudo', () => {
  it('says so on the Overview, and each section says what to add and that nothing asks for a password', async () => {
    app = await mountServers();
    await openServer(app, PROD);
    await waitFor('deploy.server.overview.privilege');
    expect(textOf('deploy.server.overview.privilege')).toBe('sudo asks for a password');
    for (const tab of ['sites', 'php', 'services', 'workers', 'cron', 'firewall']) {
      await showTab(tab);
      await waitFor(`deploy.server.${tab}.sudoRequired`);
      const notice = textOf(`deploy.server.${tab}.sudoRequired`);
      expect(notice).toContain('Changes to shop-prod need root or passwordless sudo.');
      expect(notice).toContain('deploy ALL=(ALL) NOPASSWD: ALL');
      expect(notice).toContain(`${brand.name} never asks for a sudo password.`);
    }
  });
});

describe('Activity', () => {
  it('lists the Server’s jobs, newest first, and opens one at its steps', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await showTab('activity');
    await waitFor('deploy.job.row.job_seed_site_1');
    const rows = [...document.querySelectorAll('[data-testid^="deploy.job.row."]')].map((row) =>
      row.getAttribute('data-testid'),
    );
    expect(rows).toEqual(['deploy.job.row.job_seed_workers_1', 'deploy.job.row.job_seed_site_1']);
    expect(textOf('deploy.job.row.job_seed_workers_1')).toContain('Workers · apply');
    expect(textOf('deploy.job.row.job_seed_workers_1')).toContain('Reverted');
    expect(textOf('deploy.job.row.job_seed_site_1')).toContain('Succeeded');

    await click('deploy.job.row.job_seed_workers_1');
    await waitFor('deploy.job');
    expect(byTestId('deploy.job.step.validate')?.getAttribute('data-state')).toBe('failed');
    expect(byTestId('deploy.job.step.lock')?.getAttribute('data-state')).toBe('ok');
    expect(textOf('deploy.job.failure')).toContain('Validate');
    expect(byTestId('deploy.job.cancel')).toBeNull();

    await click('deploy.job.back');
    await waitFor('deploy.job.row.job_seed_site_1');
  });

  it('a notification’s link opens the Server page at the job', async () => {
    app = await mountServers();
    await openServer(app, STAGING, 'job_seed_site_1');
    await waitFor('deploy.job');
    expect(byTestId('deploy.server.tabs.activity')?.getAttribute('data-state')).toBe('active');
    expect(byTestId('deploy.job.step.validate')?.getAttribute('data-state')).toBe('ok');
  });
});
