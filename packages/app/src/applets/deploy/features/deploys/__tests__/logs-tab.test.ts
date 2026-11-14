import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { failureText } from '../composables/context';
import en from '../locales/en.json';
import { useTargetsStore } from '../stores/targets';
import {
  byTestId,
  click,
  mountDeploy,
  SAVED_SERVER_IDS,
  settle,
  showDeploy,
  showTab,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Deploy Phase 4 plan PR 5 (DEPLOY-39): the target's Logs tab against the mock's `deploy` scenario: this computer's
// deploys, step by step. The app's and nginx's logs have one home, {applet.monitor}'s Logs tab (MON-30, D16): a link
// card leads there, with a picker for an environment with several Servers, and the tab reads no server log itself.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

describe('the Logs tab’s Deploys view', () => {
  it('shows the newest deploy step by step, its failed step tinted with its first line, and opens it', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('logs');
    const steps = await waitFor('deploy.logs.deploys.steps');
    const failed = steps.querySelector<HTMLElement>('[data-state="failed"]');
    expect(failed?.className).toContain('bg-danger-soft');
    expect(failed?.querySelector('svg')).not.toBeNull();
    const last = useTargetsStore().target('staging')?.lastRun;
    expect((byTestId('deploy.logs.deploys.pick') as HTMLSelectElement).value).toBe(last?.deployId);
    await click('deploy.logs.deploys.open');
    await waitFor('deploy.run');
  });
});

describe('the Logs tab', () => {
  it('leads with a card into {applet.monitor}’s Logs tab, and reads no server log itself', async () => {
    app = await mountDeploy();
    const reads = ['deploy.logs.sources', 'deploy.logs.read', 'deploy.logs.follow'].map((method) =>
      watchParams(app!, method),
    );
    await showDeploy(app, 'deploy.target.staging');
    await showTab('logs');
    await waitFor('deploy.logs.monitorLink');
    expect(
      byTestId('deploy.logs.deploys.steps') ?? (await waitFor('deploy.logs.deploys.steps')),
    ).not.toBeNull();
    const execute = vi.spyOn(app.shell.commands, 'execute').mockResolvedValue(undefined);
    await click('deploy.logs.openMonitor');
    expect(execute).toHaveBeenCalledWith('monitor.openServer', {
      payload: { serverId: expect.any(String) as string, tab: 'logs' },
    });
    expect(reads).toEqual([[], [], []]);
  });

  it('opens one Server of several: the migrate one first, then the one the picker chooses', async () => {
    // The picker the Environment tab shares (ServerPicker.vue, review of #412).
    app = await mountDeploy({ environment: 'fleet' });
    await showDeploy(app, 'deploy.target.fleet');
    await showTab('logs');
    const select = (await waitFor('deploy.logs.server')) as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent?.trim())).toEqual([
      'web-1 (migrates)',
      'web-2',
    ]);
    const execute = vi.spyOn(app.shell.commands, 'execute').mockResolvedValue(undefined);
    await click('deploy.logs.openMonitor');
    select.value = SAVED_SERVER_IDS.web2;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    await click('deploy.logs.openMonitor');
    expect(
      execute.mock.calls.map(([, args]) => (args as { payload: { serverId: string } }).payload.serverId),
    ).toEqual([SAVED_SERVER_IDS.web1, SAVED_SERVER_IDS.web2]);
  });

  it('shows no picker for an environment with one Server', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('logs');
    await waitFor('deploy.logs.monitorLink');
    expect(byTestId('deploy.logs.server')).toBeNull();
  });

  it('words a Server that isn’t linked, and gives the core’s words for a reason it has none for', async () => {
    // Review of #412, item 4.
    app = await mountDeploy();
    const { global } = app.shell.i18n;
    const i18n = { t: (key: string, values?: Record<string, unknown>) => global.t(key, values ?? {}) };
    const refused = (reason: string) =>
      failureText(suiteError('NOT_FOUND', 'The core’s own words.', { data: { reason } }), i18n);
    expect(refused('notLinked')).toBe(en.deploy.reason.notLinked);
    expect(refused('unsupportedOs')).toBe('The core’s own words.');
  });
});
