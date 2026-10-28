import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DeployServer, FIXTURE_REPOSITORY, seedDeployProject } from '../seed/deploy';

// The Server page's Heartbeats tab (deploy Phase 4 plan §3.5, PR 9; DEPLOY-42) against the test environment's
// server-lab container. It has no systemd, so a timer can't run there: the VM scenarios (PR 12) cover a heartbeat that
// pings. Here the tab reads the server's heartbeats and lists none, the form refuses a URL the server can't ping on its
// field, and a heartbeat with its URL set plans a change set that names the host the server will reach and never the
// URL; discarding it writes nothing on the server, the URL's file included (it is written only once the change set is
// approved). A URL set again after Review changes is deploy-phase4.spec.ts's; pings to a real Healthchecks.io check are
// e2e/manual-checks.yaml's.

const PING = 'https://hc.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';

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

test.describe('the Heartbeats tab on server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'lists no heartbeats, refuses a bad URL inline, and plans one with its host but never its URL',
    { tag: ['@DEPLOY-42'] },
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
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(project.serverId);
      await deploy.serverTab('heartbeats');
      await expect(page.getByTestId('deploy.server.heartbeats.empty')).toBeVisible({ timeout: 30_000 });

      const field = (name: string) => page.getByTestId(`deploy.server.heartbeats.form.${name}`);
      await page.getByTestId('deploy.server.heartbeats.add').click();
      await field('slug').fill('app');
      await field('url').fill('http://hc.example.com/x');
      await expect(field('url.error')).toBeVisible();
      await field('review').click();
      await expect(deploy.changes).toHaveCount(0);

      await field('url').fill(PING);
      await field('review').click();
      await expect(page.getByTestId('deploy.changes.reaches')).toContainText('hc.example.com:443', {
        timeout: 60_000,
      });
      await expect(page.locator('body')).not.toContainText('5b2f8c1e');
      await page.getByTestId('deploy.changes.discard').click();
      await expect(deploy.changes).toHaveCount(0);
      await expect(page.getByTestId('deploy.server.heartbeats.app.url')).toHaveText(
        '•••• set · hc.example.com',
      );
      // Nothing was written on the server: no unit, and no file with the URL.
      expect((await lab.sh('ls /etc/systemd/system | grep -c -- -heartbeat- || true')).trim()).toBe('0');
      expect((await lab.sh('ls /etc/*/heartbeat-app.conf 2>/dev/null | wc -l')).trim()).toBe('0');
    },
  );
});
