import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DEPLOY_SECRET, DeployServer, latestRun, releasesSection, seedDeployProject } from '../seed/deploy';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 4 plan PR 5 (DEPLOY-39), against the test environment's php-app container: after a deploy to staging,
// the Logs tab reads the app's laravel.log from the end, its `.env` value masked on the server, with the deploy's
// marker from the server's history; Follow appends a line written after it; a source the environment has no site for
// says so. Each test has its own deploy path, /srv/deploy/<id>-<environment> (seed/deploy.ts). Main's "Run a
// program?" box is answered Run.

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

const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** Appends `text` to the live release's laravel.log, as `[<now, UTC>] production.<text>`. */
async function log(server: DeployServer, text: string): Promise<void> {
  const folder = `${server.path('staging')}/current/storage/logs`;
  await server.sh(
    `mkdir -p ${quote(folder)} && printf '[%s] production.%s\\n' "$(date -u '+%Y-%m-%d %H:%M:%S')" ${quote(text)} ` +
      `>> ${quote(`${folder}/laravel.log`)}`,
  );
}

test(
  'reads the app log after a deploy, masked on the server, under the deploy’s marker, and follows it',
  { tag: ['@DEPLOY-39'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(300_000);
    await server.prepareShared('staging');
    const project = await seedDeployProject(core, pick, { deploy: releasesSection(server, {}) });
    await reloadApp(page);
    const { deploy } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.startDeploy();
    await deploy.expectPlan();
    await deploy.approve();
    await deploy.expectState('Succeeded');
    const run = await latestRun(core, project.projectId, 'staging');
    await log(server, `ERROR: could not connect with ${DEPLOY_SECRET}`);

    await deploy.back();
    await deploy.tab('logs');
    const view = page.getByTestId('deploy.logs.view');
    await expect(view).toContainText('production.ERROR: could not connect with', { timeout: 30_000 });
    await expect(view).not.toContainText(DEPLOY_SECRET);
    await expect(page.getByTestId(`deploy.logs.marker.${run.deployId}.finished`)).toContainText(
      run.releaseId ?? '',
    );
    await expect(page.getByTestId('deploy.logs.reason.nginxAccess')).toHaveText(
      'This environment has no site.',
    );

    await page.getByTestId('deploy.logs.follow').click();
    await expect(page.getByTestId('deploy.logs.follow')).toHaveAttribute('aria-pressed', 'true');
    await expect
      .poll(
        async () => {
          await log(server, 'INFO: followed');
          return (await view.textContent()) ?? '';
        },
        { timeout: 30_000, intervals: [1000] },
      )
      .toContain('production.INFO: followed');
  },
);
