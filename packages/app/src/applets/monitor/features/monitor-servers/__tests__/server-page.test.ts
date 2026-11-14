import { brand } from '@suite/brand';
import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountMonitor,
  openMenu,
  openServer,
  SERVERS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from '#app/applets/monitor/__tests__/helpers';
import { useMonitorServerStore } from '../stores/server';

// Monitor applet design §5.3 (WP 16.7; boards PulsarHealth to PulsarUpdates): a watched server's page on the mock's
// monitor scenarios.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('a watched server’s page', () => {
  it('says what it runs and when it was checked, names the kernel in its strip, and counts its tabs', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1);
    expect(textOf('monitor.server.line')).toMatch(/^Ubuntu 24\.04 · up 41 days · checked /);
    expect(textOf('monitor.server.notice')).toContain('A new kernel is installed. Reboot web-1 to load it.');
    await until(() => textOf('monitor.server.tabs.errors.count') === '4');
    expect(textOf('monitor.server.tabs.updates.count')).toBe('4');
    await click('monitor.server.notice.action');
    await waitFor('monitor.updates');
    expect(textOf('monitor.updates.command')).toBe(
      'sudo apt-get install --only-upgrade libssl3t64 openssl libcurl4t64 sudo',
    );
    expect(byTestId('monitor.updates.row.libssl3t64')?.textContent).toContain('3.0.13-0ubuntu3.5');
    expect(textOf('monitor.updates.tile.kernel')).toContain('Reboot to load');
    expect(textOf('monitor.updates.restart')).toContain('php8.3-fpm');
  });

  it('Health: four tiles, the history with the app’s closed hours as a gap, disks, processes and facts', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1);
    expect(textOf('monitor.health.tile.cpu.busy')).toContain('CPU · 2 cores');
    expect(textOf('monitor.health.tile.load.1')).toContain('Load per core');
    await waitFor('monitor.health.chart.cpu.busy');
    await until(() => textOf('monitor.health').includes(`${brand.name} was closed`));
    expect(byTestId('monitor.health.disk.1')?.textContent).toContain('/boot');
    expect(textOf('monitor.health.facts')).toContain('kernel 6.8.0-45-generic');
    await click('monitor.health.showTable');
    await waitFor('monitor.health.table');
  });

  it('Services: a failed worker with its restarts; Show logs opens Logs on its sources', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.staging1, 'services');
    const queue = await waitFor('monitor.services.row.supervisor:shop-queue');
    expect(queue.textContent).toContain('Failed');
    expect(queue.textContent).toContain('restarted 3×');
    queue.click();
    await click('monitor.services.sheet.logs');
    await waitFor('monitor.logs');
    expect(textOf('monitor.logs.filtered')).toBe('Showing 1 source');
  });

  it('Logs: a source the login can’t read says why and how to fix it; search finds a line, which opens its group', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'logs');
    await waitFor('monitor.logs.source.mysql.blocked');
    expect(byTestId('monitor.logs.source.mysql')?.getAttribute('data-disabled')).not.toBeNull();
    (await waitFor('monitor.logs.source.mysql.more')).querySelector('button')?.click();
    await until(() => textOf('monitor.logs.source.mysql.more').includes('sudo usermod -aG adm deploy'));
    const search = (await waitFor('monitor.logs.search')) as HTMLInputElement;
    search.value = 'orders_reference';
    search.dispatchEvent(new Event('input'));
    await until(() => textOf('monitor.logs.entry.0').includes('Duplicate entry'));
    await click('monitor.logs.entry.0');
    await click('monitor.logs.entry.0.group');
    await waitFor('monitor.errors.group');
    expect(textOf('monitor.errors.group')).toContain('QueryException');
  });

  it('Errors: the group with its sample’s frames; Resolve moves it to Resolved', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'errors');
    // The most frequent group, the regressed QueryException, by its own link.
    const { groups } = await app.shell.core.client.monitor.errors.list({
      serverId: SERVERS.web1,
      sort: 'count',
    });
    await app.shell.commands.execute('monitor.openErrorGroup', { payload: { groupId: groups[0]!.groupId } });
    await until(() => textOf('monitor.errors.group').includes('QueryException'));
    expect(textOf('monitor.errors.group')).toContain('Regressed');
    expect(textOf('monitor.errors.frame.0')).toContain('app/Http/Controllers/CheckoutController.php:64');
    expect(textOf('monitor.errors.status')).toContain('Open 4');
    await click('monitor.errors.resolve');
    await until(() => textOf('monitor.errors.status').includes('Resolved 4'));
  });

  it('Mute keeps the alerts and marks the server muted; Switch login reads it as root', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1);
    await openMenu('monitor.server.header.more');
    await click('monitor.server.mute');
    await waitFor('monitor.mute.dialog');
    await click('monitor.mute.forever');
    await click('monitor.mute.confirm');
    await waitFor('monitor.server.muted');
    await openMenu('monitor.server.header.more');
    await click('monitor.server.switchLogin');
    await click(`monitor.login.record.${SERVERS.web1Root}`);
    await click('monitor.login.confirm');
    await until(
      () => byTestId('monitor.server.notice') === null || !textOf('monitor.server.notice').includes('adm'),
    );
    // reka's tab triggers activate on mousedown: the page moves by command, as a trigger does.
    await openServer(app, SERVERS.web1, 'logs');
    await until(() => byTestId('monitor.logs.source.mysql.blocked') === null);
  });

  it('Stop watching offers to delete the local data: ticked, the server’s alerts go with it', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1);
    const alertsOfWeb1 = async () =>
      (await app!.shell.core.client.monitor.alerts.list({})).alerts.filter(
        (a) => a.serverId === SERVERS.web1,
      );
    expect((await alertsOfWeb1()).length).toBeGreaterThan(0);
    await openMenu('monitor.server.header.more');
    await click('monitor.server.unwatch');
    await waitFor('monitor.unwatch.dialog');
    await click('monitor.unwatch.deleteData');
    await click('monitor.unwatch.confirm');
    await waitFor('monitor.overview');
    await until(() => byTestId(`monitor.overview.server.${SERVERS.web1}`) === null);
    expect(await alertsOfWeb1()).toEqual([]);
  });

  it('a tab it doesn’t draw yet (Phase 2’s Security) shows Health', async () => {
    app = await mountMonitor();
    await app.shell.commands.execute('monitor.openServer', {
      payload: { serverId: SERVERS.web1, tab: 'security' },
    });
    await waitFor('monitor.health');
    expect(byTestId('monitor.server.tabs.security')).toBeNull();
    expect(byTestId('monitor.server.tabs.health')?.getAttribute('aria-selected')).toBe('true');
  });

  it('names a needrestart too old to run as root, and How to fix leads to its upgrade on Updates', async () => {
    app = await mountMonitor();
    // db-1 is healthy: nothing firing, so the strip names its first access gap (contract 2.62.0).
    await openServer(app, SERVERS.db1);
    const store = useMonitorServerStore();
    const detail = store.detail!;
    store.detail = {
      ...detail,
      access: { ...detail.access, gaps: [{ gap: 'needrestartOld', affects: ['updates'] }] },
    };
    await until(() => textOf('monitor.server.notice').includes('needrestart is older than 3.8'));
    await click('monitor.server.notice.action');
    await waitFor('monitor.updates.needrestartOld');
    expect(textOf('monitor.updates.restart')).toContain('sudo apt-get install --only-upgrade needrestart');
    expect(byTestId('monitor.updates.copyNeedrestartFix')).not.toBeNull();
  });

  it('a server that needs signing in says it is only checked while you are here', async () => {
    app = await mountMonitor('monitor-sign-in');
    await openServer(app, SERVERS.web1);
    expect(textOf('monitor.server.notice')).toContain('asks for a password or a code');
    expect(textOf('monitor.server.notice.action')).toBe('Sign in and check');
  });
});
