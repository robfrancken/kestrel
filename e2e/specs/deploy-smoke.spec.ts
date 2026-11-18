import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DeployServer, latestRun, releasesSection, seedDeployProject } from '../seed/deploy';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 4 plan PR 3 (DEPLOY-38, workflow 10), against the test environment's php-app container over SSH: deploy
// the fixture Laravel app to staging, then run its smoke checks from the run view. Nothing runs until Run is pressed;
// code checks run on the live release through code's server runner at readOnly; a failing check offers Roll back…,
// which opens Releases and rolls nothing back by itself. The results keep no text from the server. Main's "Run a
// program?" box, which lists the checks with the recipe, is answered Run.

const COMPOSER_INSTALL = 'composer install --no-dev --no-interaction --prefer-dist --no-progress';

const test = base.extend<{ server: DeployServer }>({
  server: async ({ app }, use) => {
    await stubMessageBoxes(app, { response: 0 });
    const server = await DeployServer.connect();
    try {
      await use(server);
    } finally {
      await server.dispose();
    }
  },
});

test.use({ requires: ['php-app'] });

test(
  'runs the smoke checks on the live release only when asked, and a failing one offers Roll back…',
  { tag: ['@DEPLOY-38'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(480_000);
    await server.prepareShared('staging');
    const project = await seedDeployProject(core, pick, {
      deploy: releasesSection(server, {
        shared: ['.env', 'database/database.sqlite'],
        build: [COMPOSER_INSTALL],
        smoke: {
          checks: [
            { id: 'sum', name: 'Arithmetic works', kind: 'code', code: 'return 1 + 1;', expect: 'truthy' },
            { id: 'zero', name: 'Zero is true', kind: 'code', code: 'return 0;', expect: 'truthy' },
          ],
        },
      }),
    });
    await reloadApp(page);
    const { deploy } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.startDeploy();
    await deploy.expectPlan(240_000);
    await deploy.approve();
    await deploy.expectState('Succeeded');
    const run = await latestRun(core, project.projectId, 'staging');

    // The run view lists the checks, and nothing has run.
    await expect(page.getByTestId('deploy.smoke.check.zero')).toContainText('Not run');
    const staging = { projectId: project.projectId, environmentKey: 'staging' };
    expect((await core.deploy.smoke.list(staging)).runs).toEqual([]);

    await page.getByTestId('deploy.smoke.run').click();
    await expect(page.getByTestId('deploy.smoke.state')).not.toHaveText('Running', { timeout: 120_000 });
    await expect(page.getByTestId('deploy.smoke.check.zero')).not.toContainText('Passed');
    const [smoke] = (await core.deploy.smoke.list(staging)).runs;
    expect(smoke).toMatchObject({ deployId: run.deployId, trigger: 'user' });
    const detail = await core.deploy.smoke.get({ smokeRunId: smoke?.smokeRunId ?? '' });
    for (const check of detail.checks)
      if (check.kind === 'code') expect(typeof check.value).not.toBe('string');

    // Roll back… opens Releases; the release stays live until the user picks one.
    await page.getByTestId('deploy.smoke.rollback').click();
    await expect(page.getByTestId('deploy.tabs.releases')).toHaveAttribute('data-state', 'active');
    expect((await core.deploy.runs.list({ ...staging, limit: 5 })).runs).toHaveLength(1);
    expect(await server.current('staging')).toBe(run.releaseId);
  },
);
