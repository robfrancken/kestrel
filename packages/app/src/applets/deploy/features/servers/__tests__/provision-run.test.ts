import { ServerDraftSchema } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  mountServers,
  openServer,
  SAVED_SERVER_IDS,
  settle,
  showTab,
  textOf,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// WP 15.19b (deploy Phase 3 plan §3.3, §3.6, §3.8, PR 8; DEPLOY-34, DEPLOY-36): provisioning runs against the mock's
// `deploy` scenario. Provision opens the run in the Provision tab, which streams module by module with the current
// module's job, says whose logins a guard checks, and offers Cancel; lockout-1's `user` guard reverts, so the run
// stops there and offers Plan again; half-1's run, which this machine lost, waits for an explicit Continue (opening
// it only reads it); Activity lists the runs; a finished run offers a Server record for the deploy user, with nothing
// secret, and the environment links; the deploy user's Server page names the record to use for server changes; and
// the Overview offers Provision this server while the Server records no profile.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const FRESH = SAVED_SERVER_IDS.fresh1;
const HALF = SAVED_SERVER_IDS.half1;
const OLD = SAVED_SERVER_IDS.old1;
const LOCKOUT = SAVED_SERVER_IDS.lockout1;
const SEEDED = 'prov_seed_half_1';
const RUN_MS = 30_000;

const runView = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-testid^="deploy.provision.run."]');
const runState = (): string => runView()?.dataset['state'] ?? '';
const moduleState = (id: string): string =>
  byTestId(`deploy.provision.runModule.${id}`)?.dataset['state'] ?? '';

async function showProvision(target: TestApp, serverId: string): Promise<void> {
  await openServer(target, serverId);
  await showTab('provision');
  await waitFor('deploy.server.provision');
  await until(() => byTestId('deploy.provision.checking') === null);
}

/** Plans the suggested profile, approves it, and returns the run the Provision tab then shows. */
async function startRun(target: TestApp, serverId: string): Promise<string> {
  await showProvision(target, serverId);
  await click('deploy.provision.plan');
  await waitFor('deploy.provision.planView');
  await click('deploy.provision.apply');
  await click('projects.confirm.run');
  await until(() => runView() !== null);
  return runView()!.dataset['testid']!.slice('deploy.provision.run.'.length);
}

/** Each value `read` gives as the page changes, in order, without repeats. */
function record(read: () => string | null): { seen: string[]; stop: () => void } {
  const seen: string[] = [];
  const note = (): void => {
    const value = read();
    if (value !== null && seen.at(-1) !== value) seen.push(value);
  };
  const observer = new MutationObserver(note);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  note();
  return { seen, stop: () => observer.disconnect() };
}

const runningModule = (): string | null =>
  document
    .querySelector<HTMLElement>(
      '[data-testid^="deploy.provision.runModule."]:is([data-state="running"], [data-state="waitingGuard"])',
    )
    ?.dataset['testid']?.slice('deploy.provision.runModule.'.length) ?? null;

describe('the run', () => {
  it('streams module by module with the current module’s job, and finishes', async () => {
    app = await mountServers();
    const resumed = watchParams(app, 'deploy.provision.resume');
    const order = record(runningModule);
    const followed = record(() => (runView()?.querySelector('[data-testid="deploy.job"]') ? 'job' : null));
    const id = await startRun(app, FRESH);
    expect(id).toMatch(/^prov_/);
    await until(() => runState() === 'succeeded', RUN_MS);
    order.stop();
    followed.stop();
    // Each module that had changes ran once, in module order.
    expect(order.seen.slice(0, 3)).toEqual(['base', 'user', 'ssh']);
    expect(new Set(order.seen).size).toBe(order.seen.length);
    expect(followed.seen).toEqual(['job']);
    for (const module of order.seen) expect(moduleState(module)).toBe('succeeded');
    expect(moduleState('fail2ban')).toBe('off');
    expect(textOf('deploy.provision.succeeded')).toContain('finished');
    expect(byTestId('deploy.provision.cancel')).toBeNull();
    expect(resumed).toEqual([]);
  });

  it('says whose logins it checks while a guard waits', async () => {
    app = await mountServers();
    const guard = record(() =>
      byTestId('deploy.provision.guard') ? textOf('deploy.provision.guard') : null,
    );
    const states = record(() => runView()?.dataset['state'] ?? null);
    await startRun(app, FRESH);
    await until(() => runState() === 'succeeded', RUN_MS);
    guard.stop();
    states.stop();
    expect(states.seen).toContain('waitingGuard');
    expect(guard.seen[0]).toBe('Checking that you can still log in as root and deploy…');
  });

  it('Stop asks first, listing the finished modules that stay, and Cancel changes nothing', async () => {
    app = await mountServers();
    const cancelled = watchParams(app, 'deploy.provision.cancel');
    // half-1's run stands still, detached, with base applied.
    await showProvision(app, HALF);
    await click('deploy.provision.unfinished.open');
    await waitFor(`deploy.provision.run.${SEEDED}`);
    expect(textOf('deploy.provision.cancel')).toBe('Stop provisioning');
    await click('deploy.provision.cancel');
    const dialog = await waitFor('shell.dialog');
    expect(dialog.textContent).toContain('Base packages');
    expect(dialog.textContent).toContain('stay on');
    // Only the current change set is put back: the module's earlier ones stay.
    expect(dialog.textContent).toContain('change sets it already applied stay');
    await click('shell.dialog.cancel');
    await until(() => byTestId('shell.dialog') === null);
    await settle(100);
    expect(cancelled).toEqual([]);
    expect(runState()).toBe('detached');
  });

  it('Stop ends the run through the core', async () => {
    app = await mountServers();
    const cancelled = watchParams(app, 'deploy.provision.cancel');
    const id = await startRun(app, FRESH);
    await click('deploy.provision.cancel');
    await click('shell.dialog.confirm');
    await until(() => runState() === 'cancelled', RUN_MS);
    expect(cancelled).toEqual([{ provisionId: id }]);
    expect(textOf('deploy.provision.cancelled')).toContain('stay applied');
    expect(byTestId('deploy.provision.planAgain')).not.toBeNull();
  });

  it('sends nothing when the run finishes while the Stop confirm is open', async () => {
    app = await mountServers();
    const cancelled = watchParams(app, 'deploy.provision.cancel');
    const toasts = watchToasts(app);
    await startRun(app, FRESH);
    await click('deploy.provision.cancel');
    await waitFor('shell.dialog');
    await until(() => runState() === 'succeeded', RUN_MS);
    await click('shell.dialog.confirm');
    await settle(100);
    expect(cancelled).toEqual([]);
    expect(toasts.filter((toast) => toast.kind === 'error')).toEqual([]);
  });

  it('stops at a module whose guard reverted, says why, and Plan again plans it again', async () => {
    app = await mountServers();
    await startRun(app, LOCKOUT);
    await until(() => runState() === 'failed', RUN_MS);
    expect(moduleState('base')).toBe('succeeded');
    expect(moduleState('user')).toBe('reverted');
    expect(moduleState('ssh')).toBe('stopped');
    expect(textOf('deploy.provision.failure')).toContain('Deploy user');
    expect(textOf('deploy.provision.failure')).toContain(
      'No fresh session reached the server after the SSH change, so it was restored.',
    );
    // The reverted job shows beside the modules.
    expect(runView()?.querySelector('[data-testid="deploy.job.failure"]')).not.toBeNull();
    const planned = watchParams(app, 'deploy.provision.plan');
    await click('deploy.provision.planAgain');
    await waitFor('deploy.provision.planView');
    expect(runView()).toBeNull();
    expect(planned).toHaveLength(1);
    expect(byTestId('deploy.provision.module.user')?.dataset['state']).toBe('apply');
    expect(byTestId('deploy.provision.module.ssh')?.dataset['state']).toBe('apply');
  });

  it('a run this machine lost only reads until Continue, which resumes it', async () => {
    app = await mountServers();
    const read = watchParams(app, 'deploy.provision.get');
    const resumed = watchParams(app, 'deploy.provision.resume');
    await showProvision(app, HALF);
    expect(textOf('deploy.provision.unfinished')).toContain('hasn’t finished');
    await click('deploy.provision.unfinished.open');
    await waitFor(`deploy.provision.run.${SEEDED}`);
    expect(runState()).toBe('detached');
    expect(textOf('deploy.provision.detached')).toContain('Continue');
    expect(moduleState('base')).toBe('succeeded');
    expect(moduleState('nginx')).toBe('pending');
    expect(read).toContainEqual({ provisionId: SEEDED });
    await settle(300);
    expect(resumed).toEqual([]);
    await click('deploy.provision.resume');
    expect(resumed).toEqual([{ provisionId: SEEDED }]);
    await until(() => runState() === 'succeeded', RUN_MS);
    // Planned again from the run's profile: nginx was in place, so it was skipped.
    expect(moduleState('nginx')).toBe('skipped');
    expect(resumed).toHaveLength(1);
  });

  it('a run’s notification link opens it read only, and never continues or starts one', async () => {
    app = await mountServers();
    const read = watchParams(app, 'deploy.provision.get');
    const moved = [
      ...['resume', 'apply', 'plan', 'cancel'].map((m) => watchParams(app!, `deploy.provision.${m}`)),
      watchParams(app, 'deploy.jobs.cancel'),
    ];
    const link = { payload: { serverId: HALF, provisionId: SEEDED } };
    await app.shell.commands.execute('deploy.openServer', link);
    await waitFor(`deploy.provision.run.${SEEDED}`);
    expect(byTestId('deploy.server.tabs.provision')?.getAttribute('data-state')).toBe('active');
    expect(runState()).toBe('detached');
    expect(read).toEqual([{ provisionId: SEEDED }]);
    // Each hand-off is a new payload: the same link opens the run again after Back.
    await click('deploy.provision.back');
    await waitFor('deploy.provision.unfinished');
    await app.shell.commands.execute('deploy.openServer', link);
    await waitFor(`deploy.provision.run.${SEEDED}`);
    await settle(300);
    expect(runState()).toBe('detached');
    expect(moved.flat()).toEqual([]);
  });

  it('Activity lists the Server’s runs, and one opens in the Provision tab', async () => {
    app = await mountServers();
    await openServer(app, HALF);
    await showTab('activity');
    await waitFor(`deploy.provision.row.${SEEDED}`);
    expect(textOf(`deploy.provision.row.${SEEDED}`)).toContain('Waiting to continue');
    await click(`deploy.provision.row.${SEEDED}`);
    await until(() => byTestId('deploy.server.tabs.provision')?.getAttribute('data-state') === 'active');
    await waitFor(`deploy.provision.run.${SEEDED}`);
    await click('deploy.provision.back');
    await waitFor('deploy.provision.unfinished');
    expect(runView()).toBeNull();
  });
});

describe('after a run', () => {
  it('saves a Server for the deploy user with nothing secret, opens it, and links environments', async () => {
    app = await mountServers();
    await startRun(app, FRESH);
    await until(() => runState() === 'succeeded', RUN_MS);
    const created = watchParams(app, 'servers.create');
    expect(textOf('deploy.provision.saveDeployServer')).toBe('Save a server for deploy@fresh-1');
    await click('deploy.provision.saveDeployServer');
    await waitFor('deploy.provision.openDeployServer');
    expect(created).toEqual([
      {
        draft: {
          name: 'deploy@fresh-1',
          host: 'fresh-1.example.com',
          port: 22,
          user: 'deploy',
          auth: 'agent',
          keyPath: null,
          jumpHosts: [],
          environment: 'staging',
          color: null,
          secretPolicy: 'store',
        },
      },
    ]);
    expect(byTestId('deploy.provision.saveDeployServer')).toBeNull();
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await click('deploy.provision.linkEnvironments');
    expect(execute.mock.calls.map(([id]) => id)).toEqual(['projects.showOverview']);
    await click('deploy.provision.openDeployServer');
    await until(() => textOf('deploy.server.name') === 'deploy@fresh-1');
  });

  it('the deploy user’s Server page names the record to use for server changes', async () => {
    app = await mountServers();
    const client = app.shell.core.client;
    // The draft schema drops the record's id.
    const prod = ServerDraftSchema.parse(await client.servers.get({ id: SAVED_SERVER_IDS.shopProd }));
    await client.servers.create({ draft: { ...prod, name: 'root@shop-prod', user: 'root' } });
    await openServer(app, SAVED_SERVER_IDS.shopProd);
    await waitFor('deploy.server.overview.sameMachine');
    expect(textOf('deploy.server.overview.sameMachine')).toBe(
      'Use root@shop-prod for server changes: it’s the same machine.',
    );
    expect(byTestId('deploy.server.overview.sudoHint')).toBeNull();
    await showTab('sites');
    await waitFor('deploy.server.sites.sudoRequired');
    expect(textOf('deploy.server.sites.sudoRequired')).toContain('Use root@shop-prod for server changes');
  });
});

describe('the Overview', () => {
  it('offers Provision this server while a supported Server records no profile', async () => {
    app = await mountServers();
    await openServer(app, OLD);
    await waitFor('deploy.server.overview.os');
    await settle(100);
    expect(byTestId('deploy.server.overview.provision')).toBeNull();
    await openServer(app, FRESH);
    await click('deploy.server.overview.provision');
    await until(() => byTestId('deploy.server.tabs.provision')?.getAttribute('data-state') === 'active');
    await waitFor('deploy.provision.precondition.os');
  });

  it('stops offering it once provisioning recorded the profile', async () => {
    app = await mountServers();
    await startRun(app, FRESH);
    await until(() => runState() === 'succeeded', RUN_MS);
    await showTab('overview');
    await waitFor('deploy.server.overview.os');
    await settle(200);
    expect(byTestId('deploy.server.overview.provision')).toBeNull();
  });
});
