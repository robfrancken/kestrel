import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  mountMonitor,
  settle,
  textOf,
  until,
  waitFor,
  type TestApp,
} from '#app/applets/monitor/__tests__/helpers';

// Monitor applet design §5.4 (WP 16.7): Settings → Tools → {applet.monitor}. The rules read as sentences whose
// thresholds and switches write `monitor.rules`; the access-line choices use the applet's own words.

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
});
