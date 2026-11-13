import { afterEach, describe, expect, it } from 'vitest';

import { useProvisionStore } from '../stores/provision';
import {
  byTestId,
  choose,
  click,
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

// WP 15.19a (deploy Phase 3 plan §3.1, §3.3, §3.8, PR 7; DEPLOY-31 to DEPLOY-33): the Provision tab against the mock's
// `deploy` scenario. It checks the Server (read-only) when it shows; a failed precondition says how to fix it and
// offers no form; the form starts from the suggestion; a pasted key with options never reaches Plan; the plan lists
// every module with what it found and its change sets; Provision sends the hash the user saw, and Discard drops the
// plan on the core.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const FRESH = SAVED_SERVER_IDS.fresh1;
const HALF = SAVED_SERVER_IDS.half1;
const OLD = SAVED_SERVER_IDS.old1;
const CI_KEY = 'AAAAC3NzaC1lZDI1NTE5AAAAIGEDq2YwdpoRK1h056y8Ht/n9Ws4/heeS0NPElT0W3Rw';

async function showProvision(target: TestApp, serverId: string): Promise<void> {
  await openServer(target, serverId);
  await showTab('provision');
  await waitFor('deploy.server.provision');
  await until(() => byTestId('deploy.provision.checking') === null);
}

describe('the check', () => {
  it('runs only once the tab shows, and never plans by itself', async () => {
    app = await mountServers();
    const checked = watchParams(app, 'deploy.provision.check');
    const planned = watchParams(app, 'deploy.provision.plan');
    await openServer(app, FRESH);
    await waitFor('deploy.server.overview.os');
    expect(checked).toEqual([]);
    await showTab('provision');
    await waitFor('deploy.provision.precondition.os');
    expect(checked).toEqual([{ serverId: FRESH }]);
    expect(planned).toEqual([]);
  });

  it('says what failed and how to fix it, with no form to plan', async () => {
    app = await mountServers();
    await showProvision(app, OLD);
    const os = await waitFor('deploy.provision.precondition.os');
    expect(os.dataset['status']).toBe('fail');
    expect(textOf('deploy.provision.precondition.os')).toContain('Ubuntu 22.04.4 LTS');
    expect(textOf('deploy.provision.precondition.os')).toContain(
      'Provisioning needs Ubuntu 24.04 or 26.04 LTS.',
    );
    expect(byTestId('deploy.provision.precondition.systemd')?.dataset['status']).toBe('ok');
    expect(byTestId('deploy.provision.profile.deployUser')).toBeNull();
    expect(byTestId('deploy.provision.plan')).toBeNull();
    expect(byTestId('deploy.provision.recheck')).not.toBeNull();
  });
});

describe('the form', () => {
  it('starts from the suggestion: PHP 8.4, NodeSource 24, deploy, the login’s key, 2 GiB swap, UTC', async () => {
    app = await mountServers();
    await showProvision(app, FRESH);
    await waitFor('deploy.provision.profile.deployUser');
    expect((byTestId('deploy.provision.profile.deployUser') as HTMLInputElement).value).toBe('deploy');
    expect(byTestId('deploy.provision.profile.php.8.4')?.getAttribute('data-state')).toBe('checked');
    expect(byTestId('deploy.provision.profile.php.8.3')?.getAttribute('data-state')).toBe('unchecked');
    expect((byTestId('deploy.provision.profile.cliDefault') as HTMLSelectElement).value).toBe('8.4');
    expect((byTestId('deploy.provision.profile.node') as HTMLSelectElement).value).toBe('nodesource-24');
    expect((byTestId('deploy.provision.profile.database') as HTMLSelectElement).value).toBe('none');
    expect((byTestId('deploy.provision.profile.rootLogin') as HTMLSelectElement).value).toBe('keys');
    expect((byTestId('deploy.provision.profile.swapMiB') as HTMLInputElement).value).toBe('2048');
    expect((byTestId('deploy.provision.profile.timezone') as HTMLInputElement).value).toBe('UTC');
    expect(byTestId('deploy.provision.profile.unattendedUpgrades')?.getAttribute('data-state')).toBe(
      'checked',
    );
    expect(byTestId('deploy.provision.profile.fail2ban')?.getAttribute('data-state')).toBe('unchecked');
    // The login's key once, with its fingerprint and comment; the line with options listed but not offered.
    expect(byTestId('deploy.provision.key.0')?.getAttribute('data-state')).toBe('checked');
    expect(textOf('deploy.provision.key.0.row')).toContain('you@this-laptop');
    expect(textOf('deploy.provision.key.0.row')).toMatch(/SHA256:[A-Za-z0-9+/]{43}/);
    expect(byTestId('deploy.provision.key.1')?.hasAttribute('disabled')).toBe(true);
    expect(textOf('deploy.provision.key.1.row')).toContain('ci');
    expect(byTestId('deploy.provision.key.2')).toBeNull();
    // Root logs in here: turning root login off would lock this login out.
    const no = byTestId('deploy.provision.profile.rootLogin')?.querySelector('option[value="no"]');
    expect(no?.hasAttribute('disabled')).toBe(true);
  });

  it('refuses a pasted key with options before Plan, and plans nothing', async () => {
    app = await mountServers();
    const planned = watchParams(app, 'deploy.provision.plan');
    await showProvision(app, FRESH);
    await type('deploy.provision.key.paste', `from="10.0.0.1" ssh-ed25519 ${CI_KEY} ci`);
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.key.error');
    expect(textOf('deploy.provision.key.error')).toContain('options');
    expect(byTestId('deploy.provision.key.2')).toBeNull();
    expect(planned).toEqual([]);
    expect(byTestId('deploy.provision.planView')).toBeNull();
  });

  it('adds a pasted key, chosen, and Plan sends it with the login’s', async () => {
    app = await mountServers();
    const planned = watchParams(app, 'deploy.provision.plan');
    await showProvision(app, FRESH);
    await type('deploy.provision.key.paste', `ssh-ed25519 ${CI_KEY} teammate@desk`);
    await click('deploy.provision.key.add');
    await waitFor('deploy.provision.key.2');
    expect(byTestId('deploy.provision.key.2')?.getAttribute('data-state')).toBe('checked');
    expect((byTestId('deploy.provision.key.paste') as HTMLTextAreaElement).value).toBe('');
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    const [params] = planned as { profile: { authorizedKeys: string[] } }[];
    expect(params?.profile.authorizedKeys).toHaveLength(2);
    expect(params?.profile.authorizedKeys[1]).toBe(`ssh-ed25519 ${CI_KEY} teammate@desk`);
  });

  it('names the field the contract refuses, and plans nothing', async () => {
    app = await mountServers();
    const planned = watchParams(app, 'deploy.provision.plan');
    await showProvision(app, FRESH);
    await type('deploy.provision.profile.deployUser', 'www-data');
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.invalid');
    expect(textOf('deploy.provision.invalid')).toContain('deploy user');
    expect(byTestId('deploy.provision.profile.deployUser')?.getAttribute('aria-invalid')).toBe('true');
    expect(planned).toEqual([]);
  });
});

describe('the plan', () => {
  it('lists each module with what it found, its warnings, and the rung', async () => {
    app = await mountServers();
    await showProvision(app, HALF);
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    expect(byTestId('deploy.provision.module.nginx')?.dataset['state']).toBe('done');
    expect(textOf('deploy.provision.module.nginx')).toContain('nginx installed');
    expect(byTestId('deploy.provision.module.swap')?.dataset['state']).toBe('done');
    expect(byTestId('deploy.provision.module.fail2ban')?.dataset['state']).toBe('off');
    expect(byTestId('deploy.provision.module.ssh')?.dataset['state']).toBe('apply');
    expect(textOf('deploy.provision.warning.deployUserSudo')).toContain('sudo');
    expect(textOf('deploy.provision.warning.passwordLoginOff')).toContain('every user');
    expect(textOf('deploy.provision.rung')).toBe('Changes here: type to confirm (default)');
    expect(textOf('deploy.provision.reaches')).toContain('The server will reach');
  });

  it('expands a module’s change sets, with a file’s diff and warnings as text', async () => {
    app = await mountServers();
    await showProvision(app, HALF);
    await click('deploy.provision.plan');
    await click('deploy.provision.module.unattendedUpgrades.toggle');
    await waitFor('deploy.provision.module.unattendedUpgrades.0');
    expect(textOf('deploy.provision.module.unattendedUpgrades.0')).toContain('Unattended upgrades');
    expect(textOf('deploy.changes.warning.foreignFile')).toContain('wasn’t written by');
    const file = [
      ...document.querySelectorAll<HTMLElement>(
        '[data-testid^="deploy.provision.module.unattendedUpgrades.0."]',
      ),
    ].find((el) => el.textContent?.includes('/etc/apt/apt.conf.d/'));
    file?.click();
    await waitFor('deploy.changes.diff');
    expect(textOf('deploy.changes.diff')).toContain('-APT::Periodic::Unattended-Upgrade "0";');
    expect(byTestId('deploy.changes.diff')?.querySelector('script, b, a')).toBeNull();
  });

  it('Provision sends the hash the user saw, then the run shows in its place', async () => {
    app = await mountServers();
    await showProvision(app, FRESH);
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    const shown = useProvisionStore().plan;
    // UI design pass v2 (board OrbProvision): one Run on <server>; the firewall's step warns it can lock you out.
    expect(textOf('deploy.provision.apply')).toBe(`Run on ${shown?.serverName}`);
    if (shown?.modules.find((module) => module.id === 'firewall')?.state === 'apply')
      expect(textOf('deploy.provision.module.firewall.lockout')).toBe('Could lock you out');
    expect(textOf('deploy.provision.applyHint')).toContain(shown?.serverName ?? '');
    const applied = watchParams(app, 'deploy.provision.apply');
    await click('deploy.provision.apply');
    await click('projects.confirm.run');
    await until(() => document.querySelector('[data-testid^="deploy.provision.run."]') !== null);
    expect(applied).toEqual([{ planId: shown?.planId, hash: shown?.hash }]);
    expect(useProvisionStore().plan).toBeNull();
    expect(byTestId('deploy.server.tabs.provision')?.getAttribute('data-state')).toBe('active');
  });

  it('a refusal is worded from the locale', async () => {
    app = await mountServers();
    const toasts = watchToasts(app);
    await showProvision(app, HALF);
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    // half-1 has a run this machine lost: Provision is refused while it waits to be continued.
    await click('deploy.provision.apply');
    await until(() => toasts.length > 0);
    expect(toasts[0]).toMatchObject({ kind: 'error', title: 'Couldn’t start provisioning' });
    expect(toasts[0]?.reason).toContain('already being provisioned');
  });

  it('Discard drops the plan on the core and returns to the form as it was', async () => {
    app = await mountServers();
    await showProvision(app, FRESH);
    await type('deploy.provision.profile.timezone', 'Europe/Berlin');
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    const planId = useProvisionStore().plan?.planId;
    const discarded = watchParams(app, 'deploy.provision.discard');
    await click('deploy.provision.discard');
    await waitFor('deploy.provision.profile.timezone');
    expect(discarded).toEqual([{ planId }]);
    expect((byTestId('deploy.provision.profile.timezone') as HTMLInputElement).value).toBe('Europe/Berlin');
  });

  it('leaving the Server drops the plan on the core', async () => {
    app = await mountServers();
    await showProvision(app, FRESH);
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    const planId = useProvisionStore().plan?.planId;
    const discarded = watchParams(app, 'deploy.provision.discard');
    await openServer(app, SAVED_SERVER_IDS.shopStaging);
    await until(() => discarded.length > 0);
    expect(discarded).toEqual([{ planId }]);
    await showTab('provision');
    await until(() => byTestId('deploy.provision.checking') === null);
    expect(byTestId('deploy.provision.planView')).toBeNull();
  });
});

// WP 15.19 (deploy Phase 3 plan §3.3): a Server linked to Project environments provisions in one of them, so the run
// reaches that Project's timeline and asks that environment's rung. The plan's hash covers the context: a changed
// choice is another plan, approved again.
describe('the environment', () => {
  const STAGING = SAVED_SERVER_IDS.shopStaging;
  const SHOP_STAGING = { projectId: PROJECT_IDS.shop, environmentKey: 'staging' };

  it('plans in the linked Project environment chosen, and in the Server’s own tag by default', async () => {
    app = await mountServers();
    await showProvision(app, STAGING);
    const select = (await waitFor('deploy.provision.context')) as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(select.selectedOptions[0]?.textContent).toContain('Staging');
    const planned = watchParams(app, 'deploy.provision.plan');
    await choose('deploy.provision.context', `${PROJECT_IDS.shop}/staging`);
    await click('deploy.provision.plan');
    await waitFor('deploy.provision.planView');
    expect(planned).toEqual([expect.objectContaining({ serverId: STAGING, context: SHOP_STAGING })]);
    const first = useProvisionStore().plan!;
    expect(first.context).toEqual(SHOP_STAGING);

    await click('deploy.provision.discard');
    await choose('deploy.provision.context', '');
    await click('deploy.provision.plan');
    await until(() => useProvisionStore().plan !== null);
    expect((planned[1] as { context?: unknown }).context).toBeUndefined();
    expect(useProvisionStore().plan!.hash).not.toBe(first.hash);
  });

  it('offers no choice for a Server linked to no Project', async () => {
    app = await mountServers();
    await showProvision(app, FRESH);
    await waitFor('deploy.provision.profile.deployUser');
    expect(byTestId('deploy.provision.context')).toBeNull();
  });
});
