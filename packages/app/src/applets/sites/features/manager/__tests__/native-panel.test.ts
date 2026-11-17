import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  inert,
  mountSites,
  showSites,
  showTab,
  sidebarMenuItem,
  SITE_IDS,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 13.17c (local sites Phase 3 plan §3.3, PR 12): the native services panel on the mock's `sites` scenario, a Mac
// where Postgres 18 is installed and running, MySQL and Mailpit can be installed, and MariaDB and Redis have no build.
// Install goes through the runtimes' confirmation; Open in database hands the loopback URL to quick connect; Mailpit
// shows its unread count and opens its own UI; logs are text; the .env lines copy; deleting an instance's data needs
// its id typed, then the destructive rung. A site's Services tab lists the instances its .env points at.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function openPanel(target: TestApp): Promise<void> {
  await showSites(target);
  await sidebarMenuItem('sites.native.open');
  await waitFor('sites.native.panel');
  await until(() => byTestId('sites.native.postgres-18.state') !== null);
}

const state = (id: string): string => byTestId(`sites.native.${id}`)?.dataset['state'] ?? '';

/** Installs a runtime through its confirmation, as the user does, and waits for the instance to be stopped. */
async function install(id: string): Promise<void> {
  await click(`sites.native.${id}.install`);
  await waitFor('sites.runtimes.confirm.dialog');
  await click('sites.runtimes.confirm');
  await until(() => state(id) === 'stopped');
}

describe('the native services panel', () => {
  it('lists each kind and line: one running, two to install, two with no build for this computer', async () => {
    app = await mountSites();
    await openPanel(app);
    expect(state('postgres-18')).toBe('running');
    expect(textOf('sites.native.postgres-18.state')).toBe('Running');
    expect(textOf('sites.native.postgres-18')).toContain('127.0.0.1:5432');
    expect(byTestId('sites.native.postgres-18.stop')).not.toBeNull();
    for (const id of ['mysql-8.4', 'mailpit-1']) {
      expect(state(id)).toBe('notInstalled');
      expect(byTestId(`sites.native.${id}.install`)).not.toBeNull();
      expect(byTestId(`sites.native.${id}.start`)).toBeNull();
    }
    for (const id of ['mariadb-11.8', 'redis-9']) {
      expect(byTestId(`sites.native.${id}.install`)).toBeNull();
      expect(byTestId(`sites.native.${id}.start`)).toBeNull();
      expect(textOf(`sites.native.${id}`)).toContain('Compose');
    }
    // MySQL is what shop's .env points at.
    expect(textOf('sites.native.mysql-8.4')).toContain('shop');
  });

  // UI hunt 2026-11-15: a status badge saying "No Docker" read as Docker missing, beside a Services tab that has it.
  it('says in plain text that these need no Docker, with no status badge', async () => {
    app = await mountSites();
    await openPanel(app);
    const note = byTestId('sites.native.noDocker');
    expect([...(note?.children ?? [])].map((part) => part.textContent?.trim())).toEqual([
      'No Docker needed',
      'Shared by every site on this computer',
    ]);
    expect(note?.closest('[data-slot="badge"]')).toBeNull();
    expect(
      byTestId('sites.native.panel')?.querySelector('[data-slot="badge"]')?.textContent ?? '',
    ).not.toContain('Docker');
  });

  it('Open in database hands the loopback URL to quick connect', async () => {
    app = await mountSites();
    await openPanel(app);
    const execute = vi.spyOn(app.shell.commands, 'execute').mockResolvedValue(undefined);
    await click('sites.native.postgres-18.openDatabase');
    expect(execute).toHaveBeenCalledWith('connections.quickConnect', {
      url: 'postgres://postgres@127.0.0.1:5432',
    });
    expect(byTestId('sites.native.mailpit-1.openDatabase')).toBeNull();
  });

  it('installs MySQL after the confirmation naming its size and host, then starts and stops it', async () => {
    app = await mountSites();
    await openPanel(app);
    const started = watchParams(app, 'sites.native.start');
    await click('sites.native.mysql-8.4.install');
    expect(textOf('sites.runtimes.confirm.dialog')).toContain('cdn.mysql.com');
    await click('sites.runtimes.confirm');
    // The row shows the install: the runtimes panel stays shut, so nothing covers the native panel.
    await until(() => state('mysql-8.4') === 'stopped');
    expect(byTestId('sites.runtimes.panel')).toBeNull();

    await click('sites.native.mysql-8.4.start');
    expect(started).toEqual([{ id: 'mysql-8.4' }]);
    await until(() => state('mysql-8.4') === 'running');
    // Stop is for every site that uses it (UI clarity audit item 45): it asks first, naming them, and Cancel keeps it.
    expect(textOf('sites.native.mysql-8.4.stop')).toBe('Stop for all sites');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await click('sites.native.mysql-8.4.stop');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Stop MySQL 8.4 for all sites?',
        message: expect.stringContaining('shop') as string,
        confirmLabel: 'Stop MySQL 8.4',
      }),
    );
    expect(state('mysql-8.4')).toBe('running');
    confirm.mockResolvedValueOnce(true);
    await click('sites.native.mysql-8.4.stop');
    await until(() => state('mysql-8.4') === 'stopped');
  });

  it("shows Mailpit's unread count, and Open mail opens its own UI on loopback", async () => {
    app = await mountSites();
    await openPanel(app);
    await install('mailpit-1');
    expect(byTestId('sites.native.mailpit-1.unread')).toBeNull();
    await click('sites.native.mailpit-1.start');
    await until(() => state('mailpit-1') === 'running');
    expect(textOf('sites.native.mailpit-1.unread')).toBe('3 unread');
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('sites.native.mailpit-1.openMail');
    expect(open).toHaveBeenCalledWith('http://127.0.0.1:8025/');
  });

  it('shows the log as text, and copies the .env lines', async () => {
    app = await mountSites();
    await openPanel(app);
    await click('sites.native.postgres-18.logs');
    const log = await waitFor('sites.native.log');
    expect(log.textContent).toContain('database system is ready to accept connections');
    expect(log.children).toHaveLength(0);
    await click('sites.native.log.close');
    expect(byTestId('sites.native.log')).toBeNull();

    const copy = vi.spyOn(app.shell.platform.clipboard, 'writeText');
    await click('sites.native.postgres-18.env.copy');
    expect(copy).toHaveBeenCalledWith(
      'DB_CONNECTION=pgsql\nDB_HOST=127.0.0.1\nDB_PORT=5432\nDB_USERNAME=postgres\nDB_PASSWORD=',
    );
  });

  it('deletes an instance’s data only once its id is typed, then after the destructive rung', async () => {
    app = await mountSites();
    await openPanel(app);
    const removed = watchParams(app, 'sites.native.remove');
    await click('sites.native.postgres-18.remove');
    await waitFor('sites.native.remove.dialog');
    expect(byTestId('sites.native.remove.typed')).toBeNull();
    await click('sites.native.remove.data');
    await waitFor('sites.native.remove.typed');
    const confirm = () => inert('sites.native.remove.confirm');
    expect(confirm()).toBe(true);
    await type('sites.native.remove.typed', 'postgres');
    expect(confirm()).toBe(true);
    await type('sites.native.remove.typed', 'postgres-18');
    expect(confirm()).toBe(false);
    await click('sites.native.remove.confirm');
    await click('projects.confirm.run');
    await until(() => removed.length === 1);
    expect(removed[0]).toEqual({ id: 'postgres-18', data: true, typed: 'postgres-18' });
    await until(() => state('postgres-18') === 'stopped');
    expect(byTestId('sites.native.remove.dialog')).toBeNull();
  });

  it('forgets an instance and keeps its data without asking for the id', async () => {
    app = await mountSites();
    await openPanel(app);
    const removed = watchParams(app, 'sites.native.remove');
    await click('sites.native.postgres-18.remove');
    await waitFor('sites.native.remove.dialog');
    await click('sites.native.remove.confirm');
    await until(() => removed.length === 1);
    expect(removed[0]).toEqual({ id: 'postgres-18', data: false });
  });
});

describe('a site’s services', () => {
  it('lists the native instances its .env points at beside its Compose services', async () => {
    app = await mountSites();
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.shop}`);
    await showTab('services');
    const row = await waitFor('sites.services.native.mysql-8.4');
    expect(row.textContent).toContain('MySQL 8.4');
    expect(row.textContent).toContain('Not installed');
    await click('sites.services.native.mysql-8.4.open');
    await waitFor('sites.native.panel');
  });

  it('Add services offers the native services too', async () => {
    // The site is in no Project, so it shows under No project (UI-19).
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.blog}`);
    await showTab('services');
    await click('sites.services.add');
    await waitFor('sites.services.add.dialog');
    await click('sites.services.add.native');
    await waitFor('sites.native.panel');
    expect(byTestId('sites.services.add.dialog')).toBeNull();
  });
});
