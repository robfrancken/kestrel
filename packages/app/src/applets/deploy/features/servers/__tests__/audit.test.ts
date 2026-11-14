import type { ServerAudit } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fixPatch, modulePatch, severityTone } from '../composables/audit';
import { useAuditStore } from '../stores/audit';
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

// Deploy Phase 4 plan §3.3, PR 6 (WP 15.24; DEPLOY-40): the Server page's Audit tab against the mock's `deploy`
// scenario. Showing the tab reads the last audit and runs nothing; Run audit runs it. Each finding shows its severity
// and, as text, its subject; a login without passwordless sudo gets a partial audit that says what needed root. Fix
// opens the Provision tab with the module's fields set and applies nothing: the user plans and provisions there. The
// audit's home is now {applet.monitor} (MON-30): a link card leads there, and deploy.openServer's `fix` (a finding's Fix
// in {applet.monitor}) opens the Provision tab the same way.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const LOCKOUT = SAVED_SERVER_IDS.lockout1;
const STAGING = SAVED_SERVER_IDS.shopStaging;
const PROD = SAVED_SERVER_IDS.shopProd;

async function showAudit(target: TestApp, serverId: string): Promise<void> {
  await openServer(target, serverId);
  await showTab('audit');
  await waitFor('deploy.server.audit');
  await until(() => byTestId('deploy.audit.loading') === null);
}

async function runAudit(): Promise<void> {
  await click('deploy.audit.run');
  await waitFor('deploy.audit.at');
  await until(() => byTestId('deploy.audit.running') === null);
}

/** The test id of the finding row for `id`; '' when none. */
const findingRow = (id: string): string =>
  document.querySelector<HTMLElement>(`[data-finding="${id}"]`)?.dataset['testid'] ?? '';

describe('the Audit tab', () => {
  it('reads only the last audit when it shows, and runs the audit on Run audit', async () => {
    app = await mountServers();
    const last = watchParams(app, 'deploy.audit.last');
    const run = watchParams(app, 'deploy.audit.run');
    await showAudit(app, STAGING);
    expect(last).toEqual([{ serverId: STAGING }]);
    expect(run).toEqual([]);
    expect(textOf('deploy.audit.empty')).toContain('not been audited');
    await runAudit();
    expect(run).toEqual([{ serverId: STAGING }]);
    expect(byTestId('deploy.audit.empty')).toBeNull();
  });

  it('lists each finding with its severity, then the ports, the sudo users and the updates waiting', async () => {
    app = await mountServers();
    await showAudit(app, STAGING);
    await runAudit();
    const password = byTestId(findingRow('passwordLogin'));
    expect(password?.dataset['severity']).toBe('high');
    expect(password?.textContent).toContain('Password login is on');
    expect(byTestId(`${findingRow('passwordLogin')}.fix`)?.textContent).toContain('SSH hardening');
    // The login's own passwordless sudo is how every change runs: the core leaves it out.
    expect(findingRow('sudoNoPassword')).toBe('');
    expect(textOf('deploy.audit.ports')).toContain('0.0.0.0:3306');
    expect(textOf('deploy.audit.ports')).toContain('mysql');
    expect(textOf('deploy.audit.sudoUser.0')).toContain('deploy');
    expect(textOf('deploy.audit.sudoUser.0')).toContain('Never asked for a password');
    expect(textOf('deploy.audit.updates')).toContain('3');
    expect(byTestId('deploy.audit.partial')).toBeNull();
  });

  it('names another user’s passwordless sudo, with no Fix', async () => {
    app = await mountServers();
    // half-1's login is root; its deploy user's sudo never asks for a password.
    await showAudit(app, SAVED_SERVER_IDS.half1);
    await runAudit();
    expect(textOf(findingRow('sudoNoPassword'))).toContain('deploy');
    // Nothing {applet.deploy} provisions fixes a sudoers line: no Fix.
    expect(byTestId(`${findingRow('sudoNoPassword')}.fix`)).toBeNull();
  });

  it('keeps the last audit: coming back shows it, without running again', async () => {
    app = await mountServers();
    await showAudit(app, STAGING);
    await runAudit();
    await showTab('overview');
    const run = watchParams(app, 'deploy.audit.run');
    await showTab('audit');
    await waitFor('deploy.audit.at');
    expect(findingRow('passwordLogin')).not.toBe('');
    expect(run).toEqual([]);
  });

  it('says what needed root when the login has no passwordless sudo', async () => {
    app = await mountServers();
    await showAudit(app, PROD);
    await runAudit();
    const partial = textOf('deploy.audit.partial');
    expect(partial).toContain('sudo');
    expect(partial).toContain('firewall');
    expect(textOf('deploy.audit.sudoUser.0')).toContain('Unknown without sudo');
  });

  it('shows what the Server sent as text, never as markup', async () => {
    app = await mountServers();
    await showAudit(app, STAGING);
    const hostile: ServerAudit = {
      serverId: STAGING,
      auditedAt: '2026-10-28T10:00:00.000Z',
      partial: false,
      needsSudo: [],
      findings: [
        { id: 'openPort', severity: 'high', subject: '<img src=x onerror=alert(1)>', fix: 'firewall' },
      ],
      ports: [{ protocol: 'tcp', address: '<b>x</b>', port: 1, process: '<i>p</i>', public: true }],
      sudoUsers: [],
      securityUpdates: null,
    };
    useAuditStore().audit = hostile;
    await flushPromises();
    expect(document.querySelector('[data-testid="deploy.server.audit"] img')).toBeNull();
    expect(document.querySelector('[data-testid="deploy.server.audit"] b')).toBeNull();
    expect(textOf(findingRow('openPort'))).toContain('<img src=x onerror=alert(1)>');
    expect(textOf('deploy.audit.ports')).toContain('<b>x</b>');
  });
});

describe('Fix', () => {
  it('opens the Provision tab with the module’s fields set, and plans and applies nothing', async () => {
    app = await mountServers();
    const sent = [
      'deploy.provision.plan',
      'deploy.provision.apply',
      'deploy.changes.plan',
      'deploy.changes.apply',
    ].map((method) => watchParams(app!, method));
    await showAudit(app, LOCKOUT);
    await runAudit();
    await click(`${findingRow('rootLogin')}.fix`);
    await waitFor('deploy.provision.profile.rootLogin');
    expect(byTestId('deploy.server.tabs.provision')?.getAttribute('data-state')).toBe('active');
    expect((byTestId('deploy.provision.profile.rootLogin') as HTMLSelectElement).value).toBe('no');
    expect(textOf('deploy.provision.fromAudit')).toContain('Root can log in');
    expect(textOf('deploy.provision.fromAudit')).toContain('SSH hardening');
    expect(sent).toEqual([[], [], [], []]);

    await showTab('audit');
    await click(`${findingRow('noFail2ban')}.fix`);
    await waitFor('deploy.provision.profile.fail2ban');
    expect(byTestId('deploy.provision.profile.fail2ban')?.getAttribute('data-state')).toBe('checked');
    // The earlier fix stays in the form.
    expect((byTestId('deploy.provision.profile.rootLogin') as HTMLSelectElement).value).toBe('no');
    expect(textOf('deploy.provision.fromAudit')).toContain('fail2ban');
    expect(sent).toEqual([[], [], [], []]);
  });

  it('leads with a card into {applet.monitor}’s Security tab, and keeps the audit below it', async () => {
    app = await mountServers();
    await showAudit(app, STAGING);
    expect(byTestId('deploy.audit.run')).not.toBeNull();
    const execute = vi.spyOn(app.shell.commands, 'execute').mockResolvedValue(undefined);
    await click('deploy.audit.openMonitor');
    expect(execute).toHaveBeenCalledWith('monitor.openServer', {
      payload: { serverId: STAGING, tab: 'security' },
    });
  });
});

describe('a finding’s Fix in {applet.monitor}', () => {
  it('deploy.openServer’s fix opens the Provision tab with the module’s fields set, and plans and applies nothing', async () => {
    app = await mountServers();
    const sent = ['deploy.provision.plan', 'deploy.provision.apply'].map((method) =>
      watchParams(app!, method),
    );
    await app.shell.commands.execute('deploy.openServer', {
      payload: { serverId: LOCKOUT, fix: 'fail2ban' },
    });
    await waitFor('deploy.provision.profile.fail2ban');
    expect(byTestId('deploy.server.tabs.provision')?.getAttribute('data-state')).toBe('active');
    expect(byTestId('deploy.provision.profile.fail2ban')?.getAttribute('data-state')).toBe('checked');
    expect(textOf('deploy.provision.fromMonitor')).toContain('fail2ban');
    expect(sent).toEqual([[], []]);
  });
});

describe('the audit’s rules', () => {
  it('sets the fields of the module that fixes a finding, and none for a module without one', () => {
    expect(fixPatch('rootLogin', false)).toEqual({ rootLogin: 'no' });
    // Root logs in here: root login with keys only still turns its password off, without locking this login out.
    expect(fixPatch('rootLogin', true)).toEqual({ rootLogin: 'keys' });
    expect(fixPatch('noUnattendedUpgrades', false)).toEqual({ unattendedUpgrades: true });
    expect(fixPatch('securityUpdates', false)).toEqual({ unattendedUpgrades: true });
    expect(fixPatch('noFail2ban', false)).toEqual({ fail2ban: true });
    // The ssh and firewall modules run on every plan: nothing to set.
    expect(fixPatch('passwordLogin', false)).toEqual({});
    expect(fixPatch('firewallOff', false)).toEqual({});
    expect(fixPatch('openPort', false)).toEqual({});
  });

  it('sets the fields of a module {applet.monitor} names, and none for one that runs on every plan', () => {
    expect(modulePatch('unattendedUpgrades')).toEqual({ unattendedUpgrades: true });
    expect(modulePatch('fail2ban')).toEqual({ fail2ban: true });
    expect(modulePatch('firewall')).toEqual({});
    expect(modulePatch('ssh')).toEqual({});
  });

  it('gives each severity a tone', () => {
    expect(['high', 'medium', 'low', 'info'].map((s) => severityTone(s as 'high'))).toEqual([
      'danger',
      'warning',
      'neutral',
      'neutral',
    ]);
  });
});
