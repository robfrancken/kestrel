import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  click,
  mountDeploy,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  showDeploy,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 15.15c (deploy Phase 2 plan §3.7, PR 16; DEPLOY-15): a deploy to the fleet environment, whose web-1 and web-2 are
// prepared together and switched together, against the mock. The run shows each Server's leg; a health check that
// fails on web-2 after the switch leaves web-1 live, and the run offers Roll back all, which undoes the whole deploy.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const WEB1 = SAVED_SERVER_IDS.web1;
const WEB2 = SAVED_SERVER_IDS.web2;

describe('a deploy to several Servers', () => {
  it('shows each Server’s leg, and Roll back all once one failed after the switch', async () => {
    app = await mountDeploy({ environment: 'fleet' });
    await showDeploy(app, 'deploy.target.fleet');
    await click('deploy.toolbar.deploy');
    await type('deploy.sheet.ref', 'mock/fail-health');
    await click('deploy.sheet.start');
    await until(() => textOf('deploy.run.state') === 'Waiting for approval', 20_000);
    expect(textOf(`deploy.run.server.${WEB1}`)).toContain('web-1');
    expect(textOf(`deploy.run.server.${WEB1}`)).toContain('Migrates');
    expect(textOf(`deploy.run.server.${WEB2}`)).toContain('web-2');

    await click('deploy.plan.approve');
    await type('projects.confirm.typed', 'fleet');
    await click('projects.confirm.run');
    await until(() => textOf('deploy.run.state') === 'Failed', 30_000);
    expect(textOf(`deploy.run.server.${WEB2}`)).toContain('Switched back');
    expect(textOf(`deploy.run.server.${WEB1}`)).toContain('Live');
    expect(textOf('deploy.run.partial')).toContain('web-1');

    const rolledBack = watchParams(app, 'deploy.rollback');
    const deployId = byTestId('deploy.run')?.getAttribute('data-deploy-id');
    await click('deploy.run.rollbackAll');
    await until(() => rolledBack.length === 1);
    expect(rolledBack).toEqual([
      { projectId: PROJECT_IDS.shop, environmentKey: 'fleet', undoDeployId: deployId },
    ]);
    await waitFor('deploy.plan');
  });
});
