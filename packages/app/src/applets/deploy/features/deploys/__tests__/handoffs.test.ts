import { afterEach, describe, expect, it } from 'vitest';

import { useDeployUiStore } from '../stores/ui';
import {
  mountDeploy,
  otherWindow,
  PROJECT_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 15.5 (deploy applet design §3.10, §4.3): the hand-offs open UI and never start anything. deploy.deploy opens the
// Deploy sheet pre-filled with the envelope's ref (review's "Deploy this"), from any applet; deploy.openDeploy and
// deploy.openFailedDeploy open a run.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('hand-offs', () => {
  it('deploy.deploy opens the sheet with the envelope’s ref, in the deploy applet, and starts nothing', async () => {
    app = await mountDeploy();
    const started = watchParams(app, 'deploy.start');
    await app.shell.commands.execute('deploy.deploy', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      payload: { ref: 'v1.4.0' },
    });
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(((await waitFor('deploy.sheet.ref')) as HTMLInputElement).value).toBe('v1.4.0');
    expect(textOf('deploy.sheet')).toContain('Deploy to Staging');
    expect(started).toEqual([]);
  });

  it('deploy.openFailedDeploy opens the run at its failure', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('deploy.openFailedDeploy', {
      payload: { deployId: 'dep_seed_staging_2' },
    });
    await waitFor('deploy.run.failure');
    expect(useDeployUiStore().runId).toBe('dep_seed_staging_2');
  });

  it('deploy.openDeploy opens a run another window started, which this window then follows', async () => {
    app = await mountDeploy();
    const { deployId } = await otherWindow(app).deploy.start({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    await app.shell.commands.execute('deploy.openDeploy', { payload: { deployId } });
    await waitFor('deploy.run');
    await until(() => textOf('deploy.run.state') === 'Waiting for approval', 15_000);
    expect(textOf('deploy.plan')).toContain('Ready to deploy to Staging');
  });
});
