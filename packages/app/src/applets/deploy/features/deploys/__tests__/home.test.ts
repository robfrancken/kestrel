import type { DeployPending } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { useRecentDeploysStore } from '../stores/recent';
import {
  byTestId,
  click,
  hold,
  mountDeploy,
  settle,
  until,
  waitFor,
  watchParams,
  watchResults,
  type TestApp,
} from './helpers';

// WP 15.15c (deploy Phase 2 plan §3.9, DEPLOY-20), UI design pass §3: Home's row for the deploy applet says how the
// window's Project's newest run went, and a notice asks for you while it failed or waits for approval. UI-3b: once
// that run has ended, the row says how far its environment is behind (deploy.pending), read once per Home visit, and
// the stat tile counts those commits (board Home v2).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STATE = 'home.tool.deploy.state';
const state = (): string => byTestId(STATE)?.textContent?.trim() ?? '';
/** The board's line: "Staging is 2 commits behind", or that it's up to date. */
const BEHIND = /^\w+ is (up to date|\d+ commits? behind)$/;

/** Leaves Home for the applet, then comes back: a new visit. */
async function revisitHome(): Promise<void> {
  app?.shell.workspace.reveal();
  await settle();
  await app?.shell.commands.execute('shell.home');
}

/** The Project's newest run, once the store has read the runs. */
async function newest(): Promise<NonNullable<ReturnType<typeof useRecentDeploysStore>['runs'][number]>> {
  await until(() =>
    useRecentDeploysStore().runs.some(
      (run) => run.projectId === app?.shell.workspace.activeProject?.projectId,
    ),
  );
  const projectId = app?.shell.workspace.activeProject?.projectId;
  const run = useRecentDeploysStore().runs.find((r) => r.projectId === projectId);
  if (!run) throw new Error('no run');
  return run;
}

describe("Home's deploy row", () => {
  it("says how the Project's newest run went, and opens the applet", async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('shell.home');
    await newest();
    await until(() => /deploy|Deploy/.test(state()) || BEHIND.test(state()));
    await click('home.tool.deploy');
    await waitFor('deploy.workbench');
  });

  it('says so while the Project has no run', async () => {
    app = await mountDeploy();
    await newest();
    useRecentDeploysStore().runs = [];
    await app.shell.commands.execute('shell.home');
    await until(() => state() === 'No deploys yet');
    expect(byTestId('home.notice')).toBeNull();
  });

  it('shows a failed run as the notice, whose button opens it', async () => {
    app = await mountDeploy();
    const run = await newest();
    const store = useRecentDeploysStore();
    store.runs = [{ ...run, state: 'failed' }, ...store.runs.filter((r) => r !== run)];
    await app.shell.commands.execute('shell.home');
    const notice = await waitFor('home.notice');
    expect(notice.getAttribute('data-tone')).toBe('failed');
    expect(notice.textContent).toMatch(/The last deploy to \w+ failed\. Its log says where\./);
    expect(byTestId(STATE)?.getAttribute('data-tone')).toBe('danger');
    // A failed run keeps its line: Home doesn't ask what waits.
    expect(state()).toMatch(/^The last deploy to \w+ failed$/);
    await click('home.notice.action');
    await waitFor('deploy.run');
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(byTestId('deploy.run')?.getAttribute('data-deploy-id')).toBe(run.deployId);
  });

  it('asks for your approval while a run waits for it', async () => {
    app = await mountDeploy();
    const run = await newest();
    const store = useRecentDeploysStore();
    store.runs = [{ ...run, state: 'awaitingApproval' }];
    await app.shell.commands.execute('shell.home');
    const notice = await waitFor('home.notice');
    expect(notice.getAttribute('data-tone')).toBe('needsYou');
    expect(byTestId('home.notice.action')?.textContent?.trim()).toBe('Review it');
    store.runs = [{ ...run, state: 'succeeded' }];
    await settle();
    expect(byTestId('home.notice')).toBeNull();
    // The run has ended, so the visit reads what waits to go out.
    await until(() => BEHIND.test(state()));
  });

  it('says how far the newest run’s environment is behind, read once per Home visit', async () => {
    app = await mountDeploy();
    const run = await newest();
    const store = useRecentDeploysStore();
    store.runs = [{ ...run, state: 'succeeded' }];
    app.shell.workspace.reveal();
    await settle();
    const sent = watchParams(app, 'deploy.pending');
    const results = watchResults(app, 'deploy.pending') as DeployPending[];
    await app.shell.commands.execute('shell.home');
    await until(() => results.length === 1);
    await settle();
    const pending = results[0]!;
    const n = pending.commits.length + pending.moreCommits;
    expect(state()).toMatch(n === 0 ? /^\w+ is up to date$/ : new RegExp(`^\\w+ is ${n} commits? behind$`));
    expect(byTestId(STATE)?.getAttribute('data-tone')).toBe(n === 0 ? 'success' : null);
    // The stat tile: the same count, with the environment as its badge.
    const tile = byTestId('home.stat.deploy');
    expect(tile?.querySelector('[data-slot="stat-tile-value"]')?.textContent).toBe(String(n));
    expect(tile?.querySelector('[data-slot="badge"]')?.getAttribute('data-tone')).toBe(
      n === 0 ? 'success' : 'warning',
    );
    expect(sent).toEqual([{ projectId: run.projectId, environmentKey: run.environmentKey }]);
    // The runs read again (a run changed somewhere): still the one read.
    store.runs = [...store.runs];
    await settle(200);
    expect(sent).toHaveLength(1);
    await revisitHome();
    await until(() => sent.length === 2);
  });

  it('keeps the run’s line while the list can’t say, and doesn’t read while a run is under way', async () => {
    app = await mountDeploy();
    const run = await newest();
    const store = useRecentDeploysStore();
    store.runs = [{ ...run, state: 'running' }];
    app.shell.workspace.reveal();
    await settle();
    const held = hold(app, 'deploy.pending');
    const sent = watchParams(app, 'deploy.pending');
    await app.shell.commands.execute('shell.home');
    await until(() => state().startsWith('Deploying to '));
    await settle(200);
    expect(sent).toHaveLength(0);
    // No count while a run is under way.
    expect(byTestId('home.stat.deploy')).toBeNull();
    // It ends during the visit: the visit reads, and the row keeps the run's line until the answer comes.
    store.runs = [{ ...run, state: 'succeeded' }];
    await until(() => sent.length === 1);
    expect(state()).toMatch(/^Last deployed to /);
    held.release();
    await until(() => BEHIND.test(state()));
  });
});
