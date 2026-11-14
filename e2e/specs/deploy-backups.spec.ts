import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DeployServer, FIXTURE_REPOSITORY, seedDeployProject } from '../seed/deploy';

// The Server page's Backups tab (deploy Phase 4 plan §3.4, PR 8; DEPLOY-41) against the test environment's server-lab
// container. It has no systemd timers and no database engine, so a timer can't run there: the VM scenarios (PR 12)
// cover a timer that fires and keeps its dumps. Here the tab reads the server's backups as root and lists none, the
// form refuses each bad value on its field before anything reaches the core, and a MySQL backup's plan is refused in
// the core's words (review of #410), because MySQL isn't installed. Install, Remove and purge, each at its rung, are
// the VM scenarios' and e2e/manual-checks.yaml's, and so is a restore (WP 15.28), which needs a running engine and an
// app with artisan; here the form refuses a SQLite file outside an app folder inline.

const test = base.extend<{ lab: DeployServer }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  lab: async ({}, use) => {
    const lab = await DeployServer.connect('server-lab');
    try {
      await use(lab);
    } finally {
      await lab.dispose();
    }
  },
});

test.describe('the Backups tab on server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'lists no backups, refuses bad values inline, and refuses a backup of an engine the server lacks',
    { tag: ['@DEPLOY-41'] },
    async ({ page, core, pick, lab }) => {
      const project = await seedDeployProject(core, pick, {
        deploy: {
          recipe: {
            strategy: 'releases',
            repository: FIXTURE_REPOSITORY,
            php: '8.3',
            shared: [],
            migrate: null,
            healthCheck: null,
          },
          environments: { staging: { path: lab.path('staging'), branch: 'main' } },
        },
        servers: ['server-lab'],
      });
      await reloadApp(page);
      const { deploy, shell } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(project.serverId);
      await deploy.serverTab('backups');
      await expect(page.getByTestId('deploy.server.backups.empty')).toBeVisible({ timeout: 30_000 });

      const field = (name: string) => page.getByTestId(`deploy.server.backups.form.${name}`);
      await page.getByTestId('deploy.server.backups.add').click();
      await field('slug').fill('Nightly');
      await field('database').fill('app; drop');
      await field('keep').fill('91');
      for (const name of ['slug', 'database', 'keep']) await expect(field(`${name}.error`)).toBeVisible();
      await expect(deploy.changes).toHaveCount(0);

      // WP 15.28: a SQLite backup names its file, under an app folder only.
      await field('engine').selectOption('sqlite');
      await field('path').fill('/etc/shadow.db');
      await field('review').click();
      await expect(field('path.error')).toBeVisible();
      await expect(deploy.changes).toHaveCount(0);

      await field('slug').fill('nightly');
      await field('database').fill('app');
      await field('keep').fill('7');
      await field('engine').selectOption('mysql');
      await field('review').click();
      await expect(shell.toast(/MySQL isn’t installed on .+ Install it from the Services tab/)).toBeVisible({
        timeout: 60_000,
      });
      await expect(deploy.changes).toHaveCount(0);
      // Nothing was written on the server.
      expect((await lab.sh('ls /etc/systemd/system | grep -c -- -backup- || true')).trim()).toBe('0');
    },
  );
});
