import { DEPLOY_FINAL_STATES, type DeployRunState } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  DeployServer,
  FIXTURE_REPOSITORY,
  latestRun,
  releasesSection,
  seedDeployProject,
} from '../seed/deploy';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 4's cross-feature e2e scenarios (deploy Phase 4 plan §6 PR 12), each a flow that crosses two features
// or survives another's events, against the test environment's php-app and server-lab containers through the real
// core: the browser suite (packages/app/test/browser) and the features' own tests cover each view against the mock.
//
// - Smoke checks (DEPLOY-38): a failing check's Roll back… leads into the rollback of the release before, which only
//   its own approval runs.
// - Logs (DEPLOY-39): Follow keeps following while a deploy started elsewhere changes the environment's run.
// - The audit (DEPLOY-40): it reads server-lab as root and changes nothing; Fix opens the Provision tab, which plans
//   nothing by itself. server-lab has no systemd, so Provision stops at that precondition and the form Fix fills isn't
//   shown there.
//
// Backups (DEPLOY-41) aren't here: server-lab has no systemd timers and no database engine, so install, remove and
// purge can't run in a container. deploy-backups.spec.ts covers the tab there; a timer that fires, Remove and purge are
// the VM scenarios' (packages/core/test/vm) and e2e/manual-checks.yaml's. Heartbeats (DEPLOY-42) and push-to-deploy
// (DEPLOY-43) get their own describe blocks below once their UI is in.
//
// Each test has its own deploy paths, /srv/deploy/<id>-<environment> (seed/deploy.ts). Main's "Run a program?" box,
// which lists the recipe's commands and its smoke checks, is answered Run.

const COMPOSER_INSTALL = 'composer install --no-dev --no-interaction --prefer-dist --no-progress';

const test = base.extend<{ server: DeployServer; lab: DeployServer }>({
  server: async ({ app }, use) => {
    await stubMessageBoxes(app, { response: 0 });
    const server = await DeployServer.connect();
    try {
      await use(server);
    } finally {
      await server.dispose();
    }
  },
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

const quote = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

/** Appends `text` to the live release's laravel.log, as `[<now, UTC>] production.<text>`. */
async function log(server: DeployServer, text: string): Promise<void> {
  const folder = `${server.path('staging')}/current/storage/logs`;
  await server.sh(
    `mkdir -p ${quote(folder)} && printf '[%s] production.%s\\n' "$(date -u '+%Y-%m-%d %H:%M:%S')" ${quote(text)} ` +
      `>> ${quote(`${folder}/laravel.log`)}`,
  );
}

/** Waits for a run the test started through the core to reach `state`. */
async function runReaches(core: CoreClient, deployId: string, state: DeployRunState): Promise<void> {
  await expect
    .poll(async () => (await core.deploy.runs.get({ deployId })).state, {
      timeout: 180_000,
      intervals: [1000],
    })
    .toBe(state);
}

test.describe('smoke checks and the rollback on php-app', () => {
  test.use({ requires: ['php-app'] });

  test(
    'a failing check’s Roll back… leads into the rollback of the release before, which only its approval runs',
    { tag: ['@DEPLOY-38'] },
    async ({ page, core, pick, server }) => {
      test.setTimeout(720_000);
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
      const staging = { projectId: project.projectId, environmentKey: 'staging' };
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openTarget('staging');
      await deploy.allowRecipe();

      // Two releases, so the failing one has one before it to go back to.
      await deploy.startDeploy();
      await deploy.expectPlan(240_000);
      await deploy.approve();
      await deploy.expectState('Succeeded');
      const first = await latestRun(core, project.projectId, 'staging');
      await deploy.back();
      await deploy.startDeploy();
      await deploy.expectPlan(240_000);
      await deploy.approve();
      await deploy.expectState('Succeeded');
      const second = await latestRun(core, project.projectId, 'staging');
      expect(second.releaseId).not.toBe(first.releaseId);

      // Neither deploy ran the checks: they run on the press.
      await expect(page.getByTestId('deploy.smoke.check.zero')).toContainText('Not run');
      expect((await core.deploy.smoke.list(staging)).runs).toEqual([]);
      await page.getByTestId('deploy.smoke.run').click();
      await expect(page.getByTestId('deploy.smoke.state')).toHaveText('Failed', { timeout: 120_000 });
      await expect(page.getByTestId('deploy.smoke.check.sum')).toContainText('Passed');
      await expect(page.getByTestId('deploy.smoke.check.zero')).toContainText('Failed');

      // Roll back… opens Releases. The failing release stays live until the rollback's own plan is approved.
      await page.getByTestId('deploy.smoke.rollback').click();
      await expect(page.getByTestId('deploy.tabs.releases')).toHaveAttribute('data-state', 'active');
      expect(await server.current('staging')).toBe(second.releaseId);
      await deploy.rollBackTo(first.releaseId ?? '');
      await deploy.expectPlan();
      await expect(deploy.plan).toContainText(`Ready to roll Staging back to ${first.releaseId ?? ''}`);
      expect(await server.current('staging')).toBe(second.releaseId);
      await deploy.approve();
      await deploy.expectState('Succeeded');
      expect(await server.current('staging')).toBe(first.releaseId);
      const rollback = await latestRun(core, project.projectId, 'staging');
      expect(rollback.kind).toBe('rollback');
      // The smoke run itself rolled nothing back: it is the only one, and still the failing release's.
      const [smoke, ...more] = (await core.deploy.smoke.list(staging)).runs;
      expect(more).toEqual([]);
      expect(smoke).toMatchObject({ deployId: second.deployId, trigger: 'user', state: 'failed' });
    },
  );
});

test.describe('logs on php-app', () => {
  test.use({ requires: ['php-app'] });

  test(
    'Follow keeps following the app log while a deploy started elsewhere runs its steps',
    { tag: ['@DEPLOY-39'] },
    async ({ page, core, pick, server }) => {
      test.setTimeout(420_000);
      await server.prepareShared('staging');
      const project = await seedDeployProject(core, pick, { deploy: releasesSection(server, {}) });
      const staging = { projectId: project.projectId, environmentKey: 'staging' };
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openTarget('staging');
      await deploy.allowRecipe();
      await deploy.startDeploy();
      await deploy.expectPlan();
      await deploy.approve();
      await deploy.expectState('Succeeded');
      await deploy.back();
      await deploy.tab('logs');

      const view = page.getByTestId('deploy.logs.view');
      const follow = page.getByTestId('deploy.logs.follow');
      /** Appends `text` until the view shows it: a follow that has stopped never does. */
      const followed = async (text: string) =>
        expect
          .poll(
            async () => {
              await log(server, text);
              return (await view.textContent()) ?? '';
            },
            { timeout: 30_000, intervals: [1000] },
          )
          .toContain(`production.${text}`);
      await follow.click();
      await expect(follow).toHaveAttribute('aria-pressed', 'true');
      await followed('INFO: before the deploy');

      // Another window (the test's own client) deploys again: each of its steps changes the environment's run, which
      // this window hears (the sidebar says so), and none of them reloads the tab or stops its follow.
      const { deployId } = await core.deploy.start(staging);
      await runReaches(core, deployId, 'awaitingApproval');
      await expect(deploy.sidebarTarget('staging')).toContainText('Waiting for approval');
      await expect(follow).toHaveAttribute('aria-pressed', 'true');
      await followed('INFO: after the deploy’s steps');

      // Its end changes the run once more: still following.
      await core.deploy.cancel({ deployId });
      await expect
        .poll(async () => DEPLOY_FINAL_STATES.includes((await core.deploy.runs.get({ deployId })).state), {
          timeout: 60_000,
        })
        .toBe(true);
      await expect(follow).toHaveAttribute('aria-pressed', 'true');
      await followed('INFO: after the deploy ended');
    },
  );
});

test.describe('the audit on server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'reads server-lab as root and changes nothing; Fix opens the Provision tab, which plans nothing by itself',
    { tag: ['@DEPLOY-40'] },
    async ({ page, core, pick, lab }) => {
      test.setTimeout(180_000);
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
      await deploy.serverTab('audit');

      // Nothing runs when the tab opens: there is no audit until Run audit.
      await expect(page.getByTestId('deploy.audit.empty')).toBeVisible({ timeout: 30_000 });
      expect(await core.deploy.audit.last({ serverId: project.serverId })).toBeNull();
      await page.getByTestId('deploy.audit.run').click();
      await expect(page.getByTestId('deploy.audit.at')).toBeVisible({ timeout: 90_000 });

      // The login has passwordless sudo, so nothing was left out: sshd's own settings were read (server-lab takes
      // passwords and refuses root), and so was what isn't installed (no ufw, unattended upgrades or fail2ban).
      const finding = (id: string) =>
        page.locator(`[data-testid^="deploy.audit.finding."][data-finding="${id}"]`);
      await expect(page.getByTestId('deploy.audit.partial')).toHaveCount(0);
      await expect(finding('passwordLogin')).toHaveAttribute('data-severity', 'high');
      await expect(finding('firewallOff')).toHaveAttribute('data-severity', 'high');
      await expect(finding('noUnattendedUpgrades')).toHaveAttribute('data-severity', 'medium');
      await expect(finding('noFail2ban')).toHaveAttribute('data-severity', 'low');
      await expect(finding('rootLogin')).toHaveCount(0);
      const kept = await core.deploy.audit.last({ serverId: project.serverId });
      expect(kept?.partial).toBe(false);
      expect(kept?.findings.map((found) => found.id)).toEqual(
        expect.arrayContaining(['passwordLogin', 'firewallOff', 'noUnattendedUpgrades', 'noFail2ban']),
      );

      // Fix opens Provision for the user to plan there. It plans and applies nothing: here Provision stops at its
      // systemd precondition, and nothing was installed.
      await finding('noFail2ban').locator('[data-testid$=".fix"]').click();
      await expect(page.getByTestId('deploy.server.tabs.provision')).toHaveAttribute('data-state', 'active');
      await expect(deploy.precondition('systemd')).toHaveAttribute('data-status', 'fail', {
        timeout: 30_000,
      });
      await expect(page.getByTestId('deploy.provision.plan')).toHaveCount(0);
      await expect(deploy.changes).toHaveCount(0);
      expect((await lab.sh('command -v fail2ban-client || true')).trim()).toBe('');
    },
  );
});
