import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import { DeployServer, FIXTURE_REPOSITORY, seedDeployProject } from '../seed/deploy';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 3's e2e scenario (deploy Phase 3 plan §6 PR 9b), against the test environment's server-lab container:
// Ubuntu 24.04 with passwordless sudo, but no systemd, as no container has. The Provision tab checks it read-only and
// shows the precondition it can't meet, with how to fix it, and offers no plan. Provisioning itself needs systemd, sshd
// and ufw: the VM tests (pnpm test:vm) and the manual checks (e2e/manual-checks.yaml) cover it.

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

test.describe('provisioning server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'shows the precondition a container can’t meet, with its fix, and offers no plan',
    { tag: ['@DEPLOY-31'] },
    async ({ page, core, pick, lab }) => {
      const project = await seedDeployProject(core, pick, {
        deploy: {
          recipe: {
            strategy: 'releases',
            repository: FIXTURE_REPOSITORY,
            php: '8.3',
            shared: [],
            migrate: null,
          },
          environments: { staging: { path: lab.path('staging'), branch: 'main' } },
        },
        servers: ['server-lab'],
      });
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(project.serverId);
      await deploy.serverTab('provision');

      const systemd = deploy.precondition('systemd');
      await expect(systemd).toHaveAttribute('data-status', 'fail', { timeout: 30_000 });
      await expect(systemd).toContainText('Provisioning needs systemd running on the server.');
      for (const id of ['os', 'apt', 'privilege', 'login'])
        await expect(deploy.precondition(id)).toHaveAttribute('data-status', 'ok');
      // Nothing to plan until the precondition is met: no profile form, no Plan; only Check again.
      await expect(page.getByTestId('deploy.provision.plan')).toHaveCount(0);
      await expect(page.getByTestId('deploy.provision.recheck')).toBeVisible();
    },
  );
});
