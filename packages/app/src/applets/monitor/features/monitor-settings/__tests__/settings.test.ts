import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  mountMonitor,
  SERVERS,
  settle,
  textOf,
  until,
  waitFor,
  type TestApp,
} from '#app/applets/monitor/__tests__/helpers';

// Monitor applet design §5.4 (WP 16.7, 16.15): Settings → Tools → {applet.monitor}. The rules read as sentences whose
// thresholds and switches write `monitor.rules`; the access-line choices use the applet's own words; each data feed
// names its host and what it sends, and refreshes only while it is on; Alert channels lists each watcher (Phase 3).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function openSection(section: string): Promise<void> {
  await app!.shell.commands.execute('settings.open', { section });
  await waitFor(`settings.section.${section}`);
}

describe('the monitor applet’s Settings page', () => {
  it('writes a rule’s threshold and its switch, and states the host-key rule instead of offering it', async () => {
    app = await mountMonitor();
    await openSection('monitor-rules');
    const disk = (await waitFor('monitor.settings.rules.disk.pct')) as HTMLInputElement;
    expect(disk.value).toBe('90');
    disk.value = '85';
    disk.dispatchEvent(new Event('change'));
    await until(() => app!.shell.settings.settings['monitor.rules'].disk.pct === 85);
    // Out of range comes back to the nearest allowed.
    disk.value = '20';
    disk.dispatchEvent(new Event('change'));
    await until(() => app!.shell.settings.settings['monitor.rules'].disk.pct === 50);
    (await waitFor('monitor.settings.rules.kernel.enabled')).click();
    await until(() => app!.shell.settings.settings['monitor.rules'].kernel.enabled === false);
    expect(byTestId('monitor.settings.rules.hostKeyChanged.enabled')).toBeNull();
    expect(textOf('monitor.settings.rules.securityUpdates')).toContain(
      'Tell me when security updates wait more than',
    );
  });

  it('names the access-line choices in its own words and writes the choice', async () => {
    app = await mountMonitor();
    await openSection('monitor-logs');
    await waitFor('monitor.settings.monitor.logs.accessLines');
    expect(textOf('monitor.settings.monitor.logs.accessLines')).toBe(
      'None5xx errors4xx and 5xxEvery request',
    );
    (await waitFor('monitor.settings.monitor.logs.accessLines.4xx')).click();
    await until(() => app!.shell.settings.settings['monitor.logs.accessLines'] === '4xx');
    await settle();
  });

  it('turns each data feed on, naming its host first; Refresh now waits for it, then refreshes', async () => {
    app = await mountMonitor();
    await openSection('monitor-vulns');
    await waitFor('monitor.settings.monitor.vulnerabilityData');
    expect(textOf('monitor.settings.vulns')).toContain('api.osv.dev');
    expect(textOf('monitor.settings.vulns')).toContain('endoflife.date');
    expect((byTestId('monitor.settings.feeds.osv.refresh') as HTMLButtonElement).disabled).toBe(true);
    (await waitFor('monitor.settings.monitor.vulnerabilityData')).click();
    await until(() => app!.shell.settings.settings['monitor.vulnerabilityData']);
    await until(() => !(byTestId('monitor.settings.feeds.osv.refresh') as HTMLButtonElement).disabled);
    byTestId('monitor.settings.feeds.osv.refresh')!.click();
    await until(() => textOf('monitor.settings.feeds.osv.last').startsWith('Refreshed'));
    expect(app.shell.settings.settings['monitor.endOfLifeData']).toBe(false);
  });

  it('writes a certificate rule’s two thresholds, the urgent one never after the first', async () => {
    app = await mountMonitor();
    await openSection('monitor-rules');
    const days = (await waitFor('monitor.settings.rules.certificate.days')) as HTMLInputElement;
    days.value = '2';
    days.dispatchEvent(new Event('change'));
    await until(() => app!.shell.settings.settings['monitor.rules'].certificate.days === 2);
    expect(app.shell.settings.settings['monitor.rules'].certificate.criticalDays).toBe(2);
  });

  it('lists each watched server’s watcher and its channels in words, and Manage… opens its sheet', async () => {
    app = await mountMonitor();
    await openSection('monitor-channels');
    const web1 = `monitor.settings.channels.${SERVERS.web1}`;
    await waitFor(web1);
    await until(() => textOf(web1).includes('Watcher not installed'));
    (await waitFor(`${web1}.manage`)).click();
    await waitFor('monitor.watcher.sheet');
    await waitFor('monitor.watcher.state');
  });
});
