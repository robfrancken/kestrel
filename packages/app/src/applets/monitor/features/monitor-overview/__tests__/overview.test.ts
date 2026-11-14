import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountMonitor,
  SERVERS,
  settle,
  textOf,
  until,
  waitFor,
  type TestApp,
} from '#app/applets/monitor/__tests__/helpers';

// Monitor applet design §5.2 and §5.5 (WP 16.7; board PulsarOverview, PulsarEmpty): the overview on the mock's
// monitor scenarios.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the monitor overview', () => {
  it('groups the watched servers by environment with their state, its tiles, the strip and Needs you', async () => {
    app = await mountMonitor();
    await waitFor(`monitor.overview.server.${SERVERS.web1}`);
    expect(textOf('monitor.overview.status')).toBe('3 servers watched · 2 need you');
    const production = byTestId('monitor.overview.group.production')!;
    expect(
      production.querySelector(`[data-testid="monitor.overview.server.${SERVERS.web1}"]`),
    ).not.toBeNull();
    expect(production.querySelector(`[data-testid="monitor.overview.server.${SERVERS.db1}"]`)).not.toBeNull();
    expect(byTestId('monitor.overview.group.staging')?.textContent).toContain('staging-1');
    expect(textOf(`monitor.overview.server.${SERVERS.web1}.state`)).toBe('Needs you');
    expect(textOf(`monitor.overview.server.${SERVERS.db1}.state`)).toBe('Healthy');
    expect(textOf(`monitor.overview.server.${SERVERS.staging1}.state`)).toBe('Problem');
    expect(textOf(`monitor.overview.server.${SERVERS.web1}`)).toContain('Reboot needed');

    expect(textOf('monitor.overview.tile.servers')).toContain('3');
    expect(textOf('monitor.overview.tile.alerts')).toContain('1 critical');
    expect(textOf('monitor.overview.tile.updates')).toContain('13');
    await until(() => textOf('monitor.overview.tile.updates').includes('oldest 5 days'));
    expect(textOf('monitor.overview.tile.errors')).toContain('128');

    expect(textOf('monitor.overview.notice')).toMatch(/^staging-1: shop-queue is down since /);
    expect(
      byTestId('monitor.overview.alerts')?.querySelectorAll('[data-testid^="monitor.overview.alert."]'),
    ).toHaveLength(3);

    // The strip's button opens what the alert is about.
    await click('monitor.overview.notice.action');
    await waitFor('monitor.services');
    expect(byTestId('monitor.server.tabs.services')?.getAttribute('data-state')).toBe('active');
  });

  it('offers only the saved servers not watched: another record of a watched machine says which watches it', async () => {
    app = await mountMonitor();
    await click('monitor.overview.watch');
    await waitFor('monitor.watch.dialog');
    expect(textOf(`monitor.watch.server.${SERVERS.web1Root}.watchedAs`)).toBe('watched as deploy@web-1');
    expect(byTestId(`monitor.watch.server.${SERVERS.web1Root}`)?.hasAttribute('disabled')).toBe(true);
    await click('monitor.watch.cancel');
    await until(() => byTestId('monitor.watch.dialog') === null);
  });

  it('with nothing watched, lists the saved servers to pick, and watching one lists it', async () => {
    app = await mountMonitor('monitor-empty');
    await waitFor('monitor.empty.noneWatched');
    expect(textOf('monitor.empty.noneWatched')).toContain('Pick a server to watch.');
    await click(`monitor.empty.noneWatched.watch.${SERVERS.web1}`);
    await waitFor(`monitor.overview.server.${SERVERS.web1}`);
    expect(textOf(`monitor.overview.server.${SERVERS.web1}.state`)).toBe('Checking');
  });

  it('a notification’s link opens the alert’s page', async () => {
    app = await mountMonitor();
    const { alerts } = await app.shell.core.client.monitor.alerts.list({ state: 'firing' });
    const reboot = alerts.find((alert) => alert.ruleId === 'kernel')!;
    await app.shell.commands.execute('monitor.openAlert', { payload: { alertId: reboot.alertId } });
    await waitFor('monitor.alert.page');
    expect(textOf('monitor.alert.page')).toContain('Reboot needed for kernel 6.8.0-49');
    expect(textOf('monitor.alert.page')).toContain('linux-image-6.8.0-49-generic');
    await settle();
  });
});
