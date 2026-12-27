import { afterEach, describe, expect, it, vi } from 'vitest';

import { useSiteLogsStore } from '../stores/logs';
import { useServicesStore } from '../stores/services';
import {
  byTestId,
  click,
  mountSites,
  showSites,
  showTab,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 13.12c (local sites design §8, §10.4, §11.1): the health ladder in the Overview with the first failing rung's one
// action, Check migrations, the Services tab (start, stop, one-shot logs, Add services), the Laravel log in the Logs
// tab, and the header's direct URL, against the mock's `sites` scenario.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

/** The Logs tab's lines (its view is virtualised, so happy-dom renders none of them). */
const logText = (): string =>
  useSiteLogsStore()
    .view.lines.map((line) => line.text)
    .join('\n');

async function showSite(siteId: string, name: string): Promise<void> {
  await click(`sites.sidebar.site.${siteId}`);
  await until(() => textOf('sites.header.name') === name);
}

describe('the health ladder', () => {
  it("shows the first failing rung's one action, and composer install follows task-vendor's log", async () => {
    // The site is in no Project, so it shows under No project (UI-19).
    app = await mountSites({ project: null });
    await showSites(app);
    await showSite(SITE_IDS.api, 'api');
    // UI-6: the first rung's sentence and action are the page's notice; the ladder shows under "N checks pass".
    await until(() => textOf('sites.notice').includes('vendor/'));
    await click('sites.overview.checks');
    await waitFor('sites.health.vendor');
    expect(byTestId('sites.health.vendor')?.dataset['first']).toBe('true');
    expect(textOf('sites.health.vendor.action')).toBe('Run composer install');
    // One action: the later failing rungs (APP_KEY) wait their turn.
    const actions = [...document.querySelectorAll<HTMLElement>('[data-testid$=".action"]')]
      .map((el) => el.dataset['testid'])
      .filter((id) => id !== 'sites.health.migrations.action');
    expect(actions).toEqual(['sites.health.vendor.action']);
    const fixes = watchParams(app, 'sites.fixCheck');

    await click('sites.health.vendor.action');

    await until(() => fixes.length === 1);
    expect(fixes[0]).toEqual({ siteId: SITE_IDS.api, action: 'composerInstall' });
    await waitFor('sites.logs.view');
    await until(() => byTestId('sites.logs.process.task-vendor')?.getAttribute('data-state') === 'checked');
    expect(useSiteLogsStore().target).toEqual({ siteId: SITE_IDS.api, process: 'task-vendor' });
    await until(() => logText().includes('Installing dependencies from lock file'));
  });

  it('checks migrations only when asked, and shows the count', async () => {
    app = await mountSites();
    await showSites(app);
    await click('sites.overview.checks');
    await waitFor('sites.health.migrations.action');
    expect(textOf('sites.health.migrations')).toContain('not checked');
    const asked = watchParams(app, 'sites.checks');

    await click('sites.health.migrations.action');

    await until(() => textOf('sites.health.migrations').includes('Migrations pending: 2'));
    expect(asked).toContainEqual({ siteId: SITE_IDS.shop, migrations: true });
  });
});

describe('the Services tab', () => {
  it('starts and stops a service, and shows its logs as text', async () => {
    app = await mountSites();
    await showSites(app);
    await showTab('services');
    await waitFor('sites.services.mysql');
    expect(textOf('sites.services.source')).toContain('compose.yaml');
    expect(textOf('sites.services.mysql.ports')).toContain('127.0.0.1:3306');

    await click('sites.services.mysql.toggle');
    await until(() => textOf('sites.services.mysql').includes('Running'));
    await click('sites.services.mysql.logs');
    await until(() => textOf('sites.services.log').includes('ready for connections'));
    // Container output is text: the view holds no element the output could have made.
    expect(byTestId('sites.services.log')?.children).toHaveLength(0);

    await click('sites.services.mysql.toggle');
    await until(() => textOf('sites.services.mysql').includes('Stopped'));
  });

  it('says plainly that there is no Docker, with no error toast', async () => {
    app = await mountSites({ scenario: 'sites-nodocker' });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await showSites(app);
    await showTab('services');
    await until(() => textOf('sites.services.runtime').includes('No Docker or Podman'));
    expect(byTestId('sites.services.startAll')).toBeNull();
    expect(byTestId('sites.services.add')).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  // Hunt 7 S1: a site without a compose file never asks Docker or Podman; Add services asks when the user adds.
  it('offers Add services without Docker, and says plainly when adding finds none', async () => {
    app = await mountSites({ scenario: 'sites-nodocker', project: null });
    const toast = vi.spyOn(app.shell.toasts, 'show');
    await showSites(app);
    await showSite(SITE_IDS.blog, 'blog');
    await showTab('services');
    await until(() => textOf('sites.services.source').includes('No compose file'));
    expect(byTestId('sites.services.runtime')).toBeNull();
    await click('sites.services.add');
    await click('sites.services.add.kind.mysql');
    await click('sites.services.add.submit');
    await until(() => toast.mock.calls.length > 0);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'error',
        title: 'The services couldn’t be added',
        reason: expect.stringContaining('No Docker or Podman with Compose was found') as string,
      }),
    );
    expect(byTestId('sites.services.add.submit')).not.toBeNull();
  });

  it('adds generated services to a site without a compose file and shows the .env lines with Copy', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await showSite(SITE_IDS.blog, 'blog');
    await showTab('services');
    await click('sites.services.add');
    await click('sites.services.add.kind.mysql');
    await click('sites.services.add.kind.redis');
    await click('sites.services.add.submit');

    await waitFor('sites.services.env.DB_HOST');
    expect(textOf('sites.services.env.DB_PORT')).toContain('3306');
    expect(textOf('sites.services.env.REDIS_HOST')).toContain('127.0.0.1');
    const copy = vi.spyOn(app.shell.platform.clipboard, 'writeText');
    await click('sites.services.env.copy');
    expect(copy).toHaveBeenCalledWith(expect.stringContaining('DB_HOST=127.0.0.1\n'));
    expect(copy.mock.calls[0]?.[0]).not.toMatch(/PASSWORD=\S/);
  });
});

// #886's follow-up (2.80.0): a generated web UI the user's edits left outside the router.
describe('a generated web UI left exposed', () => {
  it('says so on the Services tab, with how to fix it', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await showSite(SITE_IDS.blog, 'blog');
    await showTab('services');
    await click('sites.services.add');
    await click('sites.services.add.kind.mailpit');
    await click('sites.services.add.submit');
    await waitFor('sites.services.env.MAIL_HOST');
    expect(byTestId('sites.services.exposedUi.mailpit')).toBeNull();

    // The core lists a UI as exposed only for a generated file the user edited (the mock and core tests cover when).
    const store = useServicesStore();
    store.services = { ...store.services!, exposedUis: [{ service: 'mailpit', port: 8025 }] };
    const notice = await waitFor('sites.services.exposedUi.mailpit');
    expect(notice.textContent).toContain('Mailpit’s web UI on 127.0.0.1:8025 isn’t behind');
    expect(notice.textContent).toContain('undo the changes, or delete the file and add the services again');
  });
});

describe('the Logs tab and the header', () => {
  it('offers the Laravel log, read-only: no Clear', async () => {
    app = await mountSites();
    await showSites(app);
    await showTab('logs');
    // UI design pass v2 (board OutLogs): the processes are a segmented switch.
    await waitFor('sites.logs.process');
    await click('sites.logs.process.app');
    await until(() => logText().includes('Order 1042 paid'));
    expect(byTestId('sites.logs.clear')).toBeNull();
  });

  it('shows the direct loopback URL beside the site’s *.localhost one', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => /^http:\/\/127\.0\.0\.1:\d+$/.test(textOf('sites.header.directUrl')));
    expect(textOf('sites.header.url')).toMatch(/\.localhost:8180$/);
  });
});
