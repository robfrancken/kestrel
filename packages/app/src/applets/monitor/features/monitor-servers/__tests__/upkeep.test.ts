import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountMonitor,
  openMenu,
  openServer,
  SERVERS,
  settle,
  textOf,
  until,
  waitFor,
  type TestApp,
} from '#app/applets/monitor/__tests__/helpers';

// Monitor applet design §4.9 and §4.10 (WPs 16.19 and 16.20, contract 2.61.0): applying security updates, a reboot
// with its wait and check, restarting a service, and the watcher with its write-only channels, each a plan behind the
// shell's confirm gate, on the mock's monitor scenario (web-1 is production, so its rung is typed).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

/** Answers the core's confirm as the user would: on a typed rung, the name the field asks for. */
async function confirmGate(): Promise<void> {
  await waitFor('projects.confirm');
  const typed = byTestId('projects.confirm.typed') as HTMLInputElement | null;
  if (typed) {
    typed.value = typed.placeholder;
    typed.dispatchEvent(new Event('input'));
    await settle();
  }
  await click('projects.confirm.run');
}

function fill(testId: string, value: string): void {
  const input = byTestId(testId) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
}

describe('upkeep on a server’s page', () => {
  it('applies the security updates: the plan from → to with {applet.deploy}’s review, the typed gate, then the job', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'updates');
    await click('monitor.updates.apply');
    await waitFor('monitor.updates.plan.package.openssl');
    expect(textOf('monitor.updates.plan.package.openssl')).toContain('3.0.13-0ubuntu3.5');
    // {applet.deploy}'s own review, drawn through the registry: the rung its approval walks.
    await waitFor('monitor.updates.plan.change.rung');
    expect(textOf('monitor.updates.plan.change.rung')).not.toBe('');
    await click('monitor.updates.plan.approve');
    await confirmGate();
    await waitFor('monitor.updates.plan.started');
    expect(byTestId('monitor.updates.plan.showJob')).not.toBeNull();
  });

  it('keeps the plan when the gate is declined: nothing runs', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'updates');
    await click('monitor.updates.apply');
    await waitFor('monitor.updates.plan.package.openssl');
    await click('monitor.updates.plan.approve');
    await waitFor('projects.confirm');
    await click('projects.confirm.cancel');
    await until(() => byTestId('projects.confirm') === null);
    expect(byTestId('monitor.updates.plan.started')).toBeNull();
    expect((byTestId('monitor.updates.plan.approve') as HTMLButtonElement).disabled).toBe(false);
  });

  it('reboots: the plan with the kernel it comes back on, then the countdown, the wait and the check', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'updates');
    await click('monitor.updates.reboot');
    await waitFor('monitor.reboot.plan.reboot');
    expect(textOf('monitor.reboot.plan.reboot')).toContain('Comes back with kernel');
    await click('monitor.reboot.plan.approve');
    await confirmGate();
    // The dialog closes once it is scheduled: the Kernel card follows it.
    await waitFor('monitor.reboot.state');
    await until(() => byTestId('monitor.reboot.state')?.dataset['state'] === 'done');
    expect(textOf('monitor.reboot.line')).toContain('Back on kernel');
    expect(byTestId('monitor.updates.reboot')).not.toBeNull();
  });

  it('restarts a service needrestart lists from its sheet, at the execute rung', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'services');
    await click('monitor.services.row.php8.3-fpm.service');
    await waitFor('monitor.services.sheet.oldLibraries');
    await click('monitor.services.sheet.restart');
    await waitFor('monitor.restart.plan');
    await until(() => textOf('monitor.restart.plan').includes('php8.3-fpm.service'));
    await click('monitor.restart.plan.approve');
    await confirmGate();
    await waitFor('monitor.restart.plan.started');
  });
});

describe('the watcher', () => {
  it('takes a webhook and an address write-only: it shows that each is set and the host, never the address', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1);
    await openMenu('monitor.server.header.more');
    await click('monitor.server.watcher');
    await waitFor('monitor.watcher.state');
    expect(textOf('monitor.watcher.state')).toContain('Not installed');

    await click('monitor.watcher.webhook.edit');
    fill('monitor.watcher.webhook.url', 'https://hooks.example.com/T000/B000/secret-token');
    await click('monitor.watcher.webhook.save');
    await until(() => textOf('monitor.watcher.webhook.state').startsWith('Set'));
    expect(textOf('monitor.watcher.webhook.state')).toContain('hooks.example.com');
    expect(document.body.innerHTML).not.toContain('secret-token');

    await click('monitor.watcher.email.edit');
    fill('monitor.watcher.email.address', 'ops@example.com');
    await click('monitor.watcher.email.save');
    await until(() => textOf('monitor.watcher.email.state') === 'Set');
    expect(document.body.innerHTML).not.toContain('ops@example.com');

    await click('monitor.watcher.install');
    await waitFor('monitor.watcher.plan.action');
    expect(textOf('monitor.watcher.plan.action')).toContain('Installs the watcher');
    await click('monitor.watcher.plan.approve');
    await confirmGate();
    await waitFor('monitor.watcher.plan.started');
    await click('monitor.watcher.plan.close');
    await until(() => textOf('monitor.watcher.state').startsWith('Installed'));
    expect(byTestId('monitor.watcher.remove')).not.toBeNull();
  });

  it('a server without the monitor login says so, and offers to set it up in {applet.deploy}', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.db1);
    await openMenu('monitor.server.header.more');
    await click('monitor.server.watcher');
    await waitFor('monitor.watcher.needsAccess');
    expect((byTestId('monitor.watcher.install') as HTMLButtonElement).disabled).toBe(true);
    expect(byTestId('monitor.watcher.setUpAccess')).not.toBeNull();
  });
});
