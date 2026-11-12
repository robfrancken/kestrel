import { afterEach, describe, expect, it } from 'vitest';

import { useRecentDeploysStore } from '../stores/recent';
import { byTestId, click, mountDeploy, settle, until, waitFor, type TestApp } from './helpers';

// WP 15.15c (deploy Phase 2 plan §3.9, DEPLOY-20), UI design pass §3: Home's row for the deploy applet says how the
// window's Project's newest run went, and a notice asks for you while it failed or waits for approval.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STATE = 'home.tool.deploy.state';
const state = (): string => byTestId(STATE)?.textContent?.trim() ?? '';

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
    await until(() => /deploy|Deploy/.test(state()));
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
    expect(state()).toMatch(/^Last deployed to /);
  });
});
