import { afterEach, describe, expect, it, vi } from 'vitest';

import { modulePatch } from '../composables/fix';
import {
  byTestId,
  click,
  mountServers,
  openServer,
  SAVED_SERVER_IDS,
  showTab,
  textOf,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Deploy Phase 4 plan §3.3 (DEPLOY-40) and monitor applet design §2.2 (MON-30, D16): the audit's one home is
// {applet.monitor}'s Security tab, so the Server page's Audit tab is a link card into it and reads nothing itself
// (deploy.audit.* stays served for anything else that calls it). A finding's Fix there comes back as deploy.openServer's
// `fix`: the Provision tab with the module's fields set, and nothing planned or applied.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const LOCKOUT = SAVED_SERVER_IDS.lockout1;
const STAGING = SAVED_SERVER_IDS.shopStaging;

describe('the Audit tab', () => {
  it('is a link card into {applet.monitor}’s Security tab, and reads no audit itself', async () => {
    app = await mountServers();
    const reads = ['deploy.audit.last', 'deploy.audit.run'].map((method) => watchParams(app!, method));
    await openServer(app, STAGING);
    await showTab('audit');
    await waitFor('deploy.audit.monitorLink');
    expect(textOf('deploy.audit.monitorLink')).toContain('hardening');
    const execute = vi.spyOn(app.shell.commands, 'execute').mockResolvedValue(undefined);
    await click('deploy.audit.openMonitor');
    expect(execute).toHaveBeenCalledWith('monitor.openServer', {
      payload: { serverId: STAGING, tab: 'security' },
    });
    expect(reads).toEqual([[], []]);
  });
});

describe('a finding’s Fix in {applet.monitor}', () => {
  it('deploy.openServer’s fix opens the Provision tab with the module’s fields set, and plans and applies nothing', async () => {
    app = await mountServers();
    const sent = [
      'deploy.provision.plan',
      'deploy.provision.apply',
      'deploy.changes.plan',
      'deploy.changes.apply',
    ].map((method) => watchParams(app!, method));
    await app.shell.commands.execute('deploy.openServer', {
      payload: { serverId: LOCKOUT, fix: 'fail2ban' },
    });
    await waitFor('deploy.provision.profile.fail2ban');
    expect(byTestId('deploy.server.tabs.provision')?.getAttribute('data-state')).toBe('active');
    expect(byTestId('deploy.provision.profile.fail2ban')?.getAttribute('data-state')).toBe('checked');
    expect(textOf('deploy.provision.fromMonitor')).toContain('fail2ban');
    expect(sent).toEqual([[], [], [], []]);
  });

  it('sets the fields of the module it names, and none for one that runs on every plan', () => {
    expect(modulePatch('unattendedUpgrades')).toEqual({ unattendedUpgrades: true });
    expect(modulePatch('fail2ban')).toEqual({ fail2ban: true });
    expect(modulePatch('firewall')).toEqual({});
    expect(modulePatch('ssh')).toEqual({});
  });
});
