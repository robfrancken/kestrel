import { afterEach, describe, expect, it } from 'vitest';

import { inert, reasonOf } from '#app/shell/__tests__/tooltip';
import {
  byTestId,
  click,
  hold,
  mountServers,
  openServer,
  SAVED_SERVER_IDS,
  showTab,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// UI clarity, pass 2: a disabled button on the Server page says why beside it, in the user's terms, and the reason
// changes, or goes, as its condition does. One test a component, on the mock's `deploy` scenario; a request held at
// the transport keeps a busy state on screen. Since the disabledReason rollout, the button also announces the same
// reason itself (`reasonOf`) and stays focusable while it's off (`inert`).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = SAVED_SERVER_IDS.shopStaging;
const FRESH = SAVED_SERVER_IDS.fresh1;
const OLD = SAVED_SERVER_IDS.old1;

const reason = (testId: string): string | null => byTestId(testId)?.textContent?.trim() ?? null;
const gone = (testId: string): Promise<void> => until(() => byTestId(testId) === null);

async function staging(tab: string): Promise<TestApp> {
  const mounted = await mountServers();
  await openServer(mounted, STAGING);
  await waitFor('deploy.server.overview.os');
  await showTab(tab);
  return mounted;
}

async function provision(serverId: string): Promise<TestApp> {
  const mounted = await mountServers();
  await openServer(mounted, serverId);
  await showTab('provision');
  await waitFor('deploy.server.provision');
  await until(() => byTestId('deploy.provision.checking') === null);
  return mounted;
}

describe('the Server page', () => {
  it('says the Server is read again while Refresh is off', async () => {
    app = await staging('overview');
    const held = hold(app, 'deploy.servers.probe');
    await click('deploy.server.probe.refresh');
    expect(reason('deploy.server.probe.disabledReason')).toContain('Reading shop-staging again');
    expect(reasonOf('deploy.server.probe.refresh')).toContain('Reading shop-staging again');
    held.release();
    await gone('deploy.server.probe.disabledReason');
  });

  it('says a change is being planned while its buttons are off, and the sheet says it while Apply is', async () => {
    app = await staging('firewall');
    await waitFor('deploy.server.firewall.rule.0');
    const planned = hold(app, 'deploy.changes.plan');
    const plans = watchParams(app, 'deploy.changes.plan');
    const toggle = byTestId('deploy.server.firewall.disable')
      ? 'deploy.server.firewall.disable'
      : 'deploy.server.firewall.enable';
    await click(toggle);
    expect(reason('deploy.server.changes.disabledReason')).toContain(
      'Planning or applying a change on shop-staging',
    );
    // The button that changes the Server takes focus and announces the page's reason; pressing it again plans nothing.
    const button = byTestId(toggle)!;
    expect(inert(toggle)).toBe(true);
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(reasonOf(toggle)).toContain('Planning or applying a change on shop-staging');
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(plans).toHaveLength(1);
    planned.release();
    await waitFor('deploy.changes.apply');
    await gone('deploy.server.changes.disabledReason');
    expect(byTestId('deploy.changes.disabledReason')).toBeNull();
    const applied = hold(app, 'deploy.changes.apply');
    await click('deploy.changes.apply');
    expect(reason('deploy.changes.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.changes.apply')).toBe('Waiting for the server to answer…');
    applied.release();
    if (await waitFor('projects.confirm.run').catch(() => null)) await click('projects.confirm.run');
    await gone('deploy.changes');
  });
});

describe('the Audit tab', () => {
  it('says the audit is running while Run audit is off, and pressing it again runs nothing', async () => {
    app = await staging('audit');
    await waitFor('deploy.server.audit');
    await until(() => !inert('deploy.audit.run'));
    const held = hold(app, 'deploy.audit.run');
    const runs = watchParams(app, 'deploy.audit.run');
    await click('deploy.audit.run');
    expect(reason('deploy.audit.running')).toBe('Auditing the server…');
    const button = byTestId('deploy.audit.run')!;
    expect(inert('deploy.audit.run')).toBe(true);
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(reasonOf('deploy.audit.run')).toBe('Auditing the server…');
    button.click();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(runs).toHaveLength(1);
    held.release();
    await gone('deploy.audit.running');
    expect(inert('deploy.audit.run')).toBe(false);
  });
});

describe('the firewall rules', () => {
  it('says to change a rule first, and nothing once one changed', async () => {
    app = await staging('firewall');
    await waitFor('deploy.server.firewall.rule.0');
    expect(reason('deploy.server.firewall.disabledReason')).toBe(
      'Change, add or remove a rule to review it.',
    );
    expect(reasonOf('deploy.server.firewall.apply')).toBe('Change, add or remove a rule to review it.');
    expect(inert('deploy.server.firewall.add')).toBe(false);
    await click('deploy.server.firewall.rule.0.remove');
    await gone('deploy.server.firewall.disabledReason');
  });
});

describe('Backups and Heartbeats', () => {
  it('say what the server has is read while Add is off', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await waitFor('deploy.server.overview.os');
    const backups = hold(app, 'deploy.backups.list');
    const heartbeats = hold(app, 'deploy.heartbeats.list');
    await showTab('backups');
    expect(reason('deploy.server.backups.add.disabledReason')).toBe('Reading what the server has…');
    expect(reasonOf('deploy.server.backups.add')).toBe('Reading what the server has…');
    backups.release();
    await gone('deploy.server.backups.add.disabledReason');
    await showTab('heartbeats');
    expect(reason('deploy.server.heartbeats.add.disabledReason')).toBe('Reading what the server has…');
    expect(reasonOf('deploy.server.heartbeats.add')).toBe('Reading what the server has…');
    heartbeats.release();
    await gone('deploy.server.heartbeats.add.disabledReason');
  });
});

describe('provisioning', () => {
  it('asks for a key to paste, and for a PHP version before the CLI default', async () => {
    app = await provision(FRESH);
    expect(reason('deploy.provision.key.add.disabledReason')).toBe('Paste a public key above to add it.');
    expect(reasonOf('deploy.provision.key.add')).toBe('Paste a public key above to add it.');
    await type('deploy.provision.key.paste', 'ssh-ed25519 AAAA');
    await gone('deploy.provision.key.add.disabledReason');

    expect(byTestId('deploy.provision.profile.cliDefault.disabledReason')).toBeNull();
    for (const box of document.querySelectorAll<HTMLElement>(
      '[data-testid^="deploy.provision.profile.php."]',
    ))
      if (box.getAttribute('data-state') === 'checked') box.click();
    await until(
      () =>
        reason('deploy.provision.profile.cliDefault.disabledReason') === 'Pick a PHP version above first.',
    );
    await click('deploy.provision.profile.php.8.4');
    await gone('deploy.provision.profile.cliDefault.disabledReason');
  });

  it('says it waits for the server while Plan and Apply are off', async () => {
    app = await provision(FRESH);
    const planned = hold(app, 'deploy.provision.plan');
    await click('deploy.provision.plan');
    expect(reason('deploy.provision.plan.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.provision.plan')).toBe('Waiting for the server to answer…');
    planned.release();
    await waitFor('deploy.provision.planView');
    const applied = hold(app, 'deploy.provision.apply');
    await click('deploy.provision.apply');
    expect(reason('deploy.provision.apply.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.provision.apply')).toBe('Waiting for the server to answer…');
    applied.release();
    await click('projects.confirm.run');
    await until(() => document.querySelector('[data-testid^="deploy.provision.run."]') !== null);
    // While Stop asks, the run's buttons wait for the answer; Cancel ends the wait.
    await click('deploy.provision.cancel');
    await waitFor('shell.dialog');
    expect(reason('deploy.provision.run.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.provision.cancel')).toBe('Waiting for the server to answer…');
    await click('shell.dialog.cancel');
    await gone('deploy.provision.run.disabledReason');
  });

  it('says the server is checked again while Check again is off', async () => {
    app = await provision(OLD);
    const held = hold(app, 'deploy.provision.check');
    await click('deploy.provision.recheck');
    expect(reason('deploy.provision.recheck.disabledReason')).toBe('Checking the server again…');
    expect(reasonOf('deploy.provision.recheck')).toBe('Checking the server again…');
    held.release();
    await gone('deploy.provision.recheck.disabledReason');
  });
});
