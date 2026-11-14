import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DEPLOY_SECRET, DeployServer, latestRun, releasesSection, seedDeployProject } from '../seed/deploy';
import { firstCheckDone } from '../seed/monitor';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 4 plan PR 5 (DEPLOY-39) and monitor applet design §2.2 (MON-30, D16), against the test environment's
// php-app container: after a deploy to staging, the Logs tab shows it step by step, and the app's logs have one home,
// {applet.monitor}'s Logs tab, which its link card opens and which reads laravel.log with the `.env` value masked on
// the server. deploy.logs.* stays served: the core still reads the log from the end, masked, for anything that asks.
// Each test has its own deploy path, /srv/deploy/<id>-<environment> (seed/deploy.ts). Main's "Run a program?" box is
// answered Run.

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
  'after a deploy, the Logs tab shows it and leads to {applet.monitor}, which reads the app log masked on the server',
  { tag: ['@DEPLOY-39', '@MON-30'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(360_000);
    await server.prepareShared('staging');
    const project = await seedDeployProject(core, pick, { deploy: releasesSection(server, {}) });
    await reloadApp(page);
    const { deploy, monitor } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.startDeploy();
    await deploy.expectPlan();
    await deploy.approve();
    await deploy.expectState('Succeeded');
    const run = await latestRun(core, project.projectId, 'staging');
    await log(server, `ERROR: could not connect with ${DEPLOY_SECRET}`);

    // deploy.logs.* stays served: the app log from the end, masked on the server.
    const staging = { projectId: project.projectId, environmentKey: 'staging', serverId: project.serverId };
    const read = await core.deploy.logs.read({ ...staging, source: 'app' });
    const text = read.lines.map((line) => line.text).join('\n');
    expect(text).toContain('production.ERROR: could not connect with');
    expect(text).not.toContain(DEPLOY_SECRET);

    // The tab shows the deploy step by step; the server's logs are {applet.monitor}'s, for a watched server.
    await deploy.back();
    await deploy.tab('logs');
    await expect(page.getByTestId('deploy.logs.deploys.steps')).toBeVisible();
    await expect(page.getByTestId('deploy.logs.deploys.pick')).toHaveValue(run.deployId);
    await core.monitor.servers.watch({ serverId: project.serverId });
    await firstCheckDone(core, project.serverId);
    await deploy.openLogsInMonitor();
    await expect(monitor.header).toBeVisible();
    await monitor.tab('logs');
    await monitor.searchLogs('could not connect with');
    await expect(monitor.logEntry(0)).toContainText('could not connect with', { timeout: 60_000 });
    await expect(monitor.logEntry(0)).not.toContainText(DEPLOY_SECRET);
  },
);
