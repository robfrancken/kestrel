import { brand } from '@suite/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { inert } from '#app/shell/__tests__/tooltip';
import { useChangesStore } from '../stores/changes';
import {
  byTestId,
  choose,
  click,
  driftRow,
  mountServers,
  openServer,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// WP 15.15b (deploy Phase 2 plan §3.2–§3.5, PR 15; DEPLOY-23 to DEPLOY-28): the Server page's sections against the
// mock's `deploy` scenario, where shop-staging's nginx file was edited on the server and its worker file is out of
// date. Each section lists live state with drift badges, shows the project file's settings read-only with Edit in
// recipe, and ends every edit in Review changes. Drift offers Apply (overwrite, with the diff) or Keep live; a
// firewall rule set that drops this machine's SSH session says which address and port; and the TLS email lives only
// as long as the sheet that shows it.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = SAVED_SERVER_IDS.shopStaging;
const exe = brand.executableName;
const NGINX = `/etc/nginx/sites-available/${exe}-var-www-shop-staging.conf`;
const WORKER = `/etc/supervisor/conf.d/${exe}-var-www-shop-staging-queue.conf`;
const ENV = { projectId: PROJECT_IDS.shop, environmentKey: 'staging' } as const;

/** The requests deploy.changes.plan was sent, in order. */
const requests = (sent: unknown[]): unknown[] =>
  sent.map((params) => (params as { request: unknown }).request);

async function staging(tab: string): Promise<TestApp> {
  const mounted = await mountServers();
  await openServer(mounted, STAGING);
  await waitFor('deploy.server.overview.os');
  await showTab(tab);
  return mounted;
}

describe('Sites', () => {
  it('shows the project file’s site read-only, what the server holds, and each file’s drift', async () => {
    app = await staging('sites');
    await waitFor('deploy.server.site.staging');
    const card = textOf('deploy.server.site.staging');
    expect(card).toContain('staging.shop.example.com');
    expect(card).toContain('PHP 8.3');
    expect(card).toContain('64m');
    expect(card).toContain('Let’s Encrypt');
    expect(textOf('deploy.server.site.staging.live')).toContain('Enabled');
    await until(() => driftRow(NGINX) !== '');
    expect(textOf(driftRow(NGINX))).toContain('Edited on the server');
  });

  it('drift’s Keep live re-stamps the hand-edited file’s header, and plans nothing else', async () => {
    app = await staging('sites');
    await until(() => driftRow(NGINX) !== '');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click(`${driftRow(NGINX)}.keepLive`);
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'keepLive', path: NGINX }]);
    expect(textOf('deploy.changes.operation.0')).toContain(NGINX);
  });

  it('drift’s Keep live shows the hand edit it keeps: the diff from the text the last job wrote', async () => {
    app = await staging('sites');
    await until(() => driftRow(NGINX) !== '');
    await click(`${driftRow(NGINX)}.keepLive`);
    await waitFor('deploy.changes.handEdit.diff');
    expect(textOf('deploy.changes.handEdit')).toContain('Edited on the server');
    expect(textOf('deploy.changes.handEdit.diff')).toContain('+    add_header X-Debug 1;');
    expect(textOf('deploy.changes.handEdit.diff')).not.toContain('managed v1');
  });

  it('drift’s Apply overwrites the hand edit through the site’s change set, which shows it', async () => {
    app = await staging('sites');
    await until(() => driftRow(NGINX) !== '');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click(`${driftRow(NGINX)}.apply`);
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'site', ...ENV, action: 'apply' }]);
    expect(byTestId('deploy.changes.warning.handEditedOverwritten')).not.toBeNull();
  });

  it('Review changes and Remove plan the site; Edit in recipe opens the environment at its Recipe', async () => {
    app = await staging('sites');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.site.staging.apply');
    await waitFor('deploy.changes');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    await click('deploy.server.site.staging.remove');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([
      { area: 'site', ...ENV, action: 'apply' },
      { area: 'site', ...ENV, action: 'remove' },
    ]);
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    await click('deploy.server.site.staging.recipe');
    await waitFor('deploy.target.staging');
    await waitFor('deploy.recipe');
  });

  it('links Let’s Encrypt’s Subscriber Agreement beside Issue, opened through the shell (the #293 note)', async () => {
    app = await staging('sites');
    expect(byTestId('deploy.server.site.staging.terms')).toBeNull();
    await click('deploy.server.site.staging.tls');
    await click('shell.dialog.confirm');
    await click('deploy.changes.apply');
    await click('projects.confirm.run');
    await until(() => textOf('deploy.job.state') === 'Succeeded', 20_000);
    await showTab('sites');
    await waitFor('deploy.server.site.staging.terms');
    expect(textOf('deploy.server.site.staging.terms')).toContain('Subscriber Agreement');
    const open = vi.spyOn(app.shell.featureContext.platform, 'openExternal').mockResolvedValue();
    await click('deploy.server.site.staging.terms.open');
    expect(open).toHaveBeenCalledWith('https://letsencrypt.org/repository/');
  });

  it('asks before turning off HTTPS, saying the site serves plain HTTP, and Cancel plans nothing', async () => {
    app = await staging('sites');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.site.staging.tls');
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('plain HTTP');
    expect(dialog.textContent).toContain('can’t be restored');
    expect(textOf('shell.dialog.confirm')).toBe('Turn off HTTPS and delete certificate');
    await click('shell.dialog.cancel');
    await until(() => byTestId('shell.dialog') === null);
    expect(planned).toEqual([]);
    expect(byTestId('deploy.changes')).toBeNull();
  });

  it('keeps the TLS email only while the sheet shows it', async () => {
    app = await staging('sites');
    // shop-staging has a certificate: remove it first, as the user would, so the site can be issued one.
    expect(textOf('deploy.server.site.staging.tls')).toBe('Turn off HTTPS and delete certificate');
    await click('deploy.server.site.staging.tls');
    await click('shell.dialog.confirm');
    await click('deploy.changes.apply');
    await click('projects.confirm.run');
    await until(() => textOf('deploy.job.state') === 'Succeeded', 20_000);
    await showTab('sites');
    await waitFor('deploy.server.site.staging.email');
    expect(textOf('deploy.server.site.staging.tls')).toBe('Issue certificate');

    const planned = watchParams(app, 'deploy.changes.plan');
    await type('deploy.server.site.staging.email', 'ops@example.com');
    await click('deploy.server.site.staging.tls');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'tls', ...ENV, action: 'issue', email: 'ops@example.com' }]);
    expect((byTestId('deploy.server.site.staging.email') as HTMLInputElement).value).toBe('');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    expect(useChangesStore().changeSet).toBeNull();
    expect((byTestId('deploy.server.site.staging.email') as HTMLInputElement).value).toBe('');
  });
});

describe('PHP and services', () => {
  it('lists each PHP version with what it can do, and plans an install', async () => {
    app = await staging('php');
    await waitFor('deploy.server.php.8.3.remove');
    // 8.3 is already the CLI default.
    expect(byTestId('deploy.server.php.8.3.cliDefault')).toBeNull();
    expect(byTestId('deploy.server.php.8.3.install')).toBeNull();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.php.8.4.install');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'php', version: '8.4', action: 'install' }]);
  });

  it('offers each service the actions its state allows', async () => {
    app = await staging('services');
    await waitFor('deploy.server.service.mysql.stop');
    expect(byTestId('deploy.server.service.mysql.restart')).not.toBeNull();
    expect(byTestId('deploy.server.service.mysql.remove')).not.toBeNull();
    expect(byTestId('deploy.server.service.mysql.start')).toBeNull();
    expect(byTestId('deploy.server.service.mysql.install')).toBeNull();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.service.postgresql.install');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'service', service: 'postgresql', action: 'install' }]);
  });
});

describe('Workers and cron', () => {
  it('shows the project file’s workers, the out-of-date file, and plans apply and restart', async () => {
    app = await staging('workers');
    await waitFor('deploy.server.workers.staging');
    expect(textOf('deploy.server.workers.staging')).toContain('php artisan queue:work --sleep=3 --tries=3');
    await until(() => driftRow(WORKER) !== '');
    expect(textOf(driftRow(WORKER))).toContain('Differs from the project file');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.workers.staging.apply');
    await waitFor('deploy.changes');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    await click('deploy.server.workers.staging.restart');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([
      { area: 'workers', ...ENV, action: 'apply' },
      { area: 'workers', ...ENV, action: 'restart' },
    ]);
  });

  it('shows the scheduler and plans the cron file', async () => {
    app = await staging('cron');
    await waitFor('deploy.server.cron.staging');
    expect(textOf('deploy.server.cron.staging')).toContain('Laravel’s scheduler, every minute');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.cron.staging.apply');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'cron', ...ENV, action: 'apply' }]);
  });
});

describe('Firewall', () => {
  it('refuses a rule set that drops this machine’s SSH session, naming the address and port', async () => {
    app = await staging('firewall');
    await waitFor('deploy.server.firewall.rule.0');
    expect(textOf('deploy.server.firewall.status')).toContain('ufw is on');
    const toasts = watchToasts(app);
    await click('deploy.server.firewall.rule.0.remove');
    await click('deploy.server.firewall.apply');
    await until(() => toasts.length > 0);
    expect(toasts[0]?.description).toContain('203.0.113.7');
    expect(toasts[0]?.description).toContain('port 22');
    expect(byTestId('deploy.changes')).toBeNull();
  });

  it('adds a rule, says what is wrong with it, and applies the whole list in order', async () => {
    app = await staging('firewall');
    await waitFor('deploy.server.firewall.rule.2');
    await click('deploy.server.firewall.add');
    await choose('deploy.server.firewall.rule.3.action', 'limit');
    await type('deploy.server.firewall.rule.3.port', '8080');
    await type('deploy.server.firewall.rule.3.from', 'nope');
    expect(textOf('deploy.server.firewall.rule.3.error')).toContain('IP address');
    expect(inert('deploy.server.firewall.apply')).toBe(true);
    await type('deploy.server.firewall.rule.3.from', '10.0.0.0/8');
    await type('deploy.server.firewall.rule.3.comment', 'admin');
    expect(byTestId('deploy.server.firewall.rule.3.error')).toBeNull();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.firewall.apply');
    await waitFor('deploy.changes');
    const [request] = requests(planned) as { area: string; rules: unknown[] }[];
    expect(request?.area).toBe('firewall');
    expect(request?.rules).toHaveLength(4);
    expect(request?.rules[3]).toEqual({
      action: 'limit',
      port: 8080,
      toPort: null,
      proto: 'tcp',
      from: '10.0.0.0/8',
      comment: 'admin',
    });
  });

  it('turns ufw off through a change set too', async () => {
    app = await staging('firewall');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.firewall.disable');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'firewall', action: 'disable' }]);
  });
});
