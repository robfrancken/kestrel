import { brand } from '@suite/brand';

import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DeployServer, FIXTURE_REPOSITORY, latestRun, seedDeployProject } from '../seed/deploy';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 2's e2e scenarios (deploy Phase 2 plan PR 17), against the test environment's server-lab container
// (Ubuntu 24.04 with nginx, PHP-FPM, Supervisor and cron, and passwordless sudo) and php-app: the Server page's probe; a
// site applied, then hand-edited on the server, shown and kept; a worker under Supervisor and the scheduler in cron;
// the write-only `.env` editor; and a deploy to two Servers at once. Each test has its own deploy paths,
// /srv/deploy/<id>-<environment> (seed/deploy.ts). Main's "Run a program?" box is answered Run. The firewall and
// Let's Encrypt can't run in a container: they are manual checks (e2e/manual-checks.yaml).

/** What a deploy path's managed files are called: `<exe>-` and the path's segments joined with `-` (changes/templates.ts). */
const managedName = (path: string) => `${brand.executableName}-${path.split('/').filter(Boolean).join('-')}`;

const test = base.extend<{ lab: DeployServer }>({
  lab: async ({ app }, use) => {
    await stubMessageBoxes(app, { response: 0 });
    const lab = await DeployServer.connect('server-lab');
    try {
      await use(lab);
    } finally {
      await lab.dispose();
    }
  },
});

/** A `releases` recipe for staging on `server`, with the Phase 2 settings given. */
function section(
  server: DeployServer,
  staging: Record<string, unknown> = {},
  recipe: Record<string, unknown> = {},
) {
  return {
    recipe: {
      strategy: 'releases',
      repository: FIXTURE_REPOSITORY,
      php: '8.3',
      shared: [],
      migrate: null,
      healthCheck: null,
      ...recipe,
    },
    environments: { staging: { path: server.path('staging'), branch: 'main', ...staging } },
  };
}

test.describe('the Server page on server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'probes the Server: its system, access, PHP and tools',
    { tag: ['@DEPLOY-21'] },
    async ({ page, core, pick, lab }) => {
      const project = await seedDeployProject(core, pick, { deploy: section(lab), servers: ['server-lab'] });
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(project.serverId);
      await expect(deploy.overview('os')).toContainText('Ubuntu 24.04', { timeout: 30_000 });
      await expect(deploy.overview('privilege')).toContainText('Passwordless sudo');
      await expect(deploy.overview('php')).toContainText('PHP 8.3');
      await expect(deploy.overview('tools')).toContainText('nginx');
    },
  );

  test(
    'applies a site, shows the hand edit made on the server, and keeps it live',
    { tag: ['@DEPLOY-22', '@DEPLOY-23', '@DEPLOY-24'] },
    async ({ page, core, pick, lab }) => {
      test.setTimeout(300_000);
      const domain = `${lab.id}.lab.test`;
      await lab.liveRelease('staging');
      const project = await seedDeployProject(core, pick, {
        deploy: section(lab, { site: { domains: [domain], tls: 'none', clientMaxBodySize: '16m' } }),
        servers: ['server-lab'],
      });
      const siteFile = `/etc/nginx/sites-available/${managedName(lab.path('staging'))}.conf`;
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(project.serverId);
      await deploy.serverTab('sites');

      // Review changes: the nginx file and its pool, root's, with their diffs and the rung, then Apply.
      await deploy.review(deploy.sectionAction('site.staging.apply'));
      await expect(page.getByTestId('deploy.changes.diff').first()).toContainText(`server_name ${domain};`);
      await expect(page.getByTestId('deploy.changes.warning.appUserSudo')).toBeVisible();
      await deploy.applyChanges();
      expect((await lab.sh(`curl -s -H 'Host: ${domain}' http://127.0.0.1/up`)).trim()).toBe('ok');
      expect(await lab.sh(`curl -s -H 'Host: ${domain}' http://127.0.0.1/index.php`)).toBe('fpm-fcgi');

      // A teammate edits it on the server: the page shows the edit, and Keep live records it as it is.
      await lab.sh(`printf '# tuned by hand\\n' | sudo -n tee -a '${siteFile}' >/dev/null`);
      await page.getByTestId('deploy.job.back').click();
      await page.getByTestId('deploy.server.probe.refresh').click();
      await deploy.serverTab('sites');
      const file = deploy.managedFile(siteFile);
      await expect(file).toContainText('Edited on the server', { timeout: 30_000 });
      await deploy.review(file.locator('[data-testid$=".keepLive"]'));
      await deploy.applyChanges();
      await page.getByTestId('deploy.job.back').click();
      await deploy.serverTab('sites');
      await expect(deploy.managedFile(siteFile)).toContainText('Up to date', { timeout: 30_000 });
      expect(await lab.sh(`cat '${siteFile}'`)).toContain('# tuned by hand');
    },
  );

  test(
    'runs a worker under Supervisor and the scheduler from cron, once the recipe is allowed',
    { tag: ['@DEPLOY-27'] },
    async ({ page, core, pick, lab }) => {
      test.setTimeout(300_000);
      await lab.liveRelease('staging');
      const project = await seedDeployProject(core, pick, {
        deploy: section(lab, {
          workers: [{ name: 'queue', command: 'sleep 600', processes: 1 }],
          schedule: true,
        }),
        servers: ['server-lab'],
      });
      const name = managedName(lab.path('staging'));
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      // The worker and the scheduler are the recipe's own commands: main's box allows them with it.
      await deploy.openTarget('staging');
      await deploy.allowRecipe();

      await deploy.openServer(project.serverId);
      await deploy.serverTab('workers');
      await deploy.review(deploy.sectionAction('workers.staging.apply'));
      await deploy.applyChanges();
      expect(await lab.sh(`sudo -n supervisorctl status '${name}-queue:*'`)).toContain('RUNNING');

      await page.getByTestId('deploy.job.back').click();
      await deploy.serverTab('cron');
      await deploy.review(deploy.sectionAction('cron.staging.apply'));
      await deploy.applyChanges();
      expect(await lab.sh(`cat '/etc/cron.d/${name}'`)).toContain('php artisan schedule:run');
    },
  );
});

test.describe('the .env editor on php-app', () => {
  test.use({ requires: ['php-app'] });

  test(
    'sets a key write-only: its name is listed, and its value never comes back',
    { tag: ['@DEPLOY-18'] },
    async ({ page, core, pick }) => {
      const server = await DeployServer.connect('php-app');
      try {
        const secret = `e2e-${server.id}-mail-secret`;
        const project = await seedDeployProject(core, pick, { deploy: section(server) });
        await reloadApp(page);
        const { deploy } = pagesFor(page);
        await deploy.show(project.projectId);
        await deploy.openTarget('staging');
        await deploy.tab('environment');
        await expect(deploy.env).toBeVisible();
        await deploy.setEnv('MAIL_PASSWORD', secret);
        await expect(deploy.envKey('MAIL_PASSWORD')).toBeVisible({ timeout: 30_000 });
        await expect(page.locator('body')).not.toContainText(secret);
        await expect(page.getByTestId('deploy.env.key.MAIL_PASSWORD.value')).toHaveCount(0);
        expect(await server.sh(`cat '${server.path('staging')}/shared/.env'`)).toContain(
          `MAIL_PASSWORD="${secret}"`,
        );
        // Opened again, the editor lists the name only.
        await reloadApp(page);
        await deploy.show(project.projectId);
        await deploy.openTarget('staging');
        await deploy.tab('environment');
        await expect(deploy.envKey('MAIL_PASSWORD')).toBeVisible();
        await expect(page.locator('body')).not.toContainText(secret);
      } finally {
        await server.dispose();
      }
    },
  );
});

test.describe('a deploy to php-app and server-lab together', () => {
  test.use({ requires: ['php-app', 'server-lab'] });

  test(
    'prepares on both Servers, asks once, and switches both',
    { tag: ['@DEPLOY-15'] },
    async ({ page, core, pick, lab }) => {
      test.setTimeout(300_000);
      // The same deploy path and repository on both: their commits have the same SHAs (seed/deploy.ts).
      const app = await DeployServer.connect('php-app', lab.id);
      try {
        const sha = await app.commitSame('v1', '2026-10-24T09:00:00Z');
        expect(await lab.commitSame('v1', '2026-10-24T09:00:00Z')).toBe(sha);
        const project = await seedDeployProject(core, pick, {
          deploy: section(
            lab,
            {},
            { repository: lab.repository, php: null, build: ['echo "built $DEPLOY_COMMIT"'] },
          ),
          servers: ['php-app', 'server-lab'],
        });
        await reloadApp(page);
        const { deploy } = pagesFor(page);
        await deploy.show(project.projectId);
        await deploy.openTarget('staging');
        await deploy.allowRecipe();
        await deploy.startDeploy();
        await deploy.expectPlan();
        // One plan and one approval for both Servers.
        await deploy.approve();
        await deploy.expectState('Succeeded');
        for (const id of Object.values(project.serverIds)) await expect(deploy.runServer(id)).toBeVisible();
        const run = await latestRun(core, project.projectId, 'staging');
        expect(run).toMatchObject({ serverCount: 2, partial: false, sha });
        for (const [server, leg] of [
          [app, run.servers.find((s) => s.serverName === 'php-app')],
          [lab, run.servers.find((s) => s.serverName === 'server-lab')],
        ] as const) {
          expect(leg?.live).toBe(true);
          expect(await server.current('staging')).toBe(leg?.releaseId);
          expect((await server.sh(`cat '${server.path('staging')}/current/public/version.txt'`)).trim()).toBe(
            'v1',
          );
        }
      } finally {
        await app.dispose();
      }
    },
  );
});
