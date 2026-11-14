import { brand } from '@suite/brand';

import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  DeployServer,
  FIXTURE_REPOSITORY,
  latestRun,
  releasesSection,
  seedDeployProject,
} from '../seed/deploy';
import { firstCheckDone } from '../seed/monitor';
import { stubMessageBoxes } from './helpers';

// Deploy Phase 4's cross-feature e2e scenarios (deploy Phase 4 plan §6 PR 12), each a flow that crosses two features
// or survives another's events, against the test environment's php-app and server-lab containers through the real
// core: the browser suite (packages/app/test/browser) and the features' own tests cover each view against the mock.
//
// - Smoke checks (DEPLOY-38): a failing check's Roll back… leads into the rollback of the release before, which only
//   its own approval runs.
// - The audit (DEPLOY-40, MON-30): deploy.audit.* still reads server-lab as root and changes nothing; its one home is
//   {applet.monitor}'s Security tab, which the Audit tab's link card opens, and a hardening finding's Fix there opens the
//   Provision tab, which plans nothing by itself. server-lab has no systemd, so Provision stops at that precondition
//   and the form Fix fills isn't shown there. The server logs' one home is {applet.monitor} too: deploy-logs.spec.ts.
//
// - Heartbeats (DEPLOY-42): a URL set again after Review changes refuses Apply until the change set is reviewed again,
//   and only the URL's host is ever shown. Planning an install checks no systemd and no curl on the server (only root
//   and a supported system), so server-lab reaches the plan; its systemctl shim can't start a heartbeat's timer, so
//   nothing is applied here, and the refusal comes before anything is written.
//
// Backups (DEPLOY-41) aren't here: server-lab has no systemd timers and no database engine, so install, remove and
// purge can't run in a container. deploy-backups.spec.ts covers the tab there; a timer that fires, Remove and purge are
// the VM scenarios' (packages/core/test/vm) and e2e/manual-checks.yaml's, as a heartbeat that pings is theirs
// (deploy-heartbeats.spec.ts covers its tab).
//
// - Push-to-deploy (DEPLOY-43): Rotate replaces the key line on the Server with a new key's, and Revoke takes it away,
//   each at the deploy rung, with each private key only on main's clipboard. deploy-ci.spec.ts covers setting it up and
//   the workflow file. `copied: false` can't be made here (a test build's clipboard always takes the key): the CI tab's
//   own tests (ci.test.ts) cover its Rotate offer.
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

/** A Project whose staging is server-lab, deployed to by no test here: for the Server page's tabs. */
const labProject = (lab: DeployServer): Parameters<typeof seedDeployProject>[2] => ({
  deploy: {
    recipe: { strategy: 'releases', repository: FIXTURE_REPOSITORY, php: '8.3', shared: [], migrate: null },
    environments: { staging: { path: lab.path('staging'), branch: 'main' } },
  },
  servers: ['server-lab'],
});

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
      await expect(deploy.plan).toContainText(`Roll Staging back to ${first.releaseId ?? ''}`);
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

test.describe('the audit on server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'deploy.audit.* reads server-lab and changes nothing; the Audit tab leads to {applet.monitor}, whose Fix plans nothing',
    { tag: ['@DEPLOY-40', '@MON-30'] },
    async ({ page, core, pick, lab }) => {
      test.setTimeout(240_000);
      const project = await seedDeployProject(core, pick, labProject(lab));
      const serverId = project.serverId;

      // deploy.audit.* stays served. The login has passwordless sudo, so nothing was left out: sshd's own settings
      // were read (server-lab takes passwords and refuses root), and so was what isn't installed (no ufw, unattended
      // upgrades or fail2ban).
      expect(await core.deploy.audit.last({ serverId })).toBeNull();
      const audit = await core.deploy.audit.run({ serverId });
      expect(audit.partial).toBe(false);
      expect(audit.findings.map((found) => found.id)).toEqual(
        expect.arrayContaining(['passwordLogin', 'firewallOff', 'noUnattendedUpgrades', 'noFail2ban']),
      );
      expect(audit.findings.map((found) => found.id)).not.toContain('rootLogin');
      expect((await core.deploy.audit.last({ serverId }))?.auditedAt).toBe(audit.auditedAt);

      // The audit's one home is {applet.monitor}'s Security tab, for a watched server: its hardening, read with the first
      // check's updates.
      await core.monitor.servers.watch({ serverId });
      await firstCheckDone(core, serverId);
      await expect
        .poll(async () => (await core.monitor.hardening.list({ serverId })).checkedAt, { timeout: 120_000 })
        .not.toBeNull();
      await reloadApp(page);
      const { deploy, monitor } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(serverId);
      await deploy.openAuditInMonitor();
      await expect(monitor.header).toBeVisible();
      await monitor.tab('security');
      await expect(monitor.hardeningRow('noFail2ban')).toBeVisible();
      await expect(monitor.hardeningRow('firewallOff')).toBeVisible();

      // Fix opens {applet.deploy}'s Provision tab for the user to plan there. It plans and applies nothing: here
      // Provision stops at its systemd precondition, and nothing was installed.
      await monitor.fixHardening('noFail2ban');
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

test.describe('heartbeats on server-lab', () => {
  test.use({ requires: ['server-lab'] });

  test(
    'a URL set again after Review changes refuses Apply until reviewed again, writes nothing, and shows only hosts',
    { tag: ['@DEPLOY-42'] },
    async ({ page, core, pick, lab }) => {
      test.setTimeout(240_000);
      // example.com URLs: each path names a check, which only the server's own timer may ever see.
      const first = 'https://hc.example.com/ping/0d3a4e6f-9a7b-4c2d-8e3f-4f5a6b7c8d9e';
      const second = 'https://ping.example.com/ping/7c1e5a9b-2d4f-4b6a-9c8e-1a3b5d7f9e2c';
      const pathOf = (url: string) => new URL(url).pathname;
      const slug = 'uptime';
      const exe = brand.executableName;
      /** The heartbeat's units and the files that would hold its URL, as the server has them now. */
      const written = async () =>
        (
          await lab.sh(
            `ls /etc/systemd/system/${exe}-heartbeat-${slug}* /etc/${exe}/heartbeat-${slug}* 2>/dev/null | wc -l`,
          )
        ).trim();
      const project = await seedDeployProject(core, pick, labProject(lab));
      const { serverId } = project;
      await reloadApp(page);
      const { deploy } = pagesFor(page);
      await deploy.show(project.projectId);
      await deploy.openServer(serverId);
      await deploy.serverTab('heartbeats');
      await expect(page.getByTestId('deploy.server.heartbeats.empty')).toBeVisible({ timeout: 30_000 });

      // The form sends the URL to the core once, then Review changes plans the install with it: the change set names
      // the host and port the server will reach, and the list the host, never the URL.
      const field = (name: string) => page.getByTestId(`deploy.server.heartbeats.form.${name}`);
      await page.getByTestId('deploy.server.heartbeats.add').click();
      await field('slug').fill(slug);
      await field('url').fill(first);
      await field('every').selectOption('5');
      await deploy.review(field('review'));
      await expect(page.getByTestId('deploy.changes.request')).toHaveText(`Heartbeat · install · ${slug}`);
      await expect(page.getByTestId('deploy.changes.reaches')).toHaveText(
        'The server will reach hc.example.com:443',
      );
      await expect(page.getByTestId(`deploy.server.heartbeats.${slug}.url`)).toHaveText(
        '•••• set · hc.example.com',
      );

      // Another window sets a new URL while this one shows the change set planned with the first. Apply is refused
      // before it asks (no approval box) and before anything reaches the server: the sheet asks for a new review.
      await core.deploy.heartbeats.setUrl({ serverId, slug, secret: second });
      await page.getByTestId('deploy.changes.apply').click();
      await expect(page.getByTestId('deploy.changes.stale')).toHaveText(
        'These changes are out of date. Review them again before applying.',
      );
      await expect(page.getByTestId('deploy.changes.apply')).toHaveCount(0);
      await expect(page.getByTestId('projects.confirm')).toHaveCount(0);
      expect(await written()).toBe('0');

      // Review again plans with the URL the core holds now.
      await page.getByTestId('deploy.changes.again').click();
      await expect(page.getByTestId('deploy.changes.reaches')).toHaveText(
        'The server will reach ping.example.com:443',
        { timeout: 60_000 },
      );
      await expect(page.getByTestId('deploy.changes.stale')).toHaveCount(0);
      await expect(page.getByTestId('deploy.changes.apply')).toBeEnabled();
      const html = await page.content();
      for (const url of [first, second]) expect(html).not.toContain(pathOf(url));
      expect(html).toContain('ping.example.com');
      await page.getByTestId('deploy.changes.discard').click();
      await expect(deploy.changes).toHaveCount(0);

      // The core's own answer to the same order: PREVIEW_REQUIRED `mismatch`. Its list holds the host alone.
      const planned = await core.deploy.changes.plan({
        serverId,
        request: { area: 'heartbeat', action: 'install', slug, every: 5 },
      });
      expect(JSON.stringify(planned)).not.toContain(pathOf(second));
      await core.deploy.heartbeats.setUrl({ serverId, slug, secret: first });
      await expect(
        core.deploy.changes.apply({ changeSetId: planned.changeSetId, hash: planned.hash }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
      await core.deploy.changes.discard({ changeSetId: planned.changeSetId });
      const { heartbeats } = await core.deploy.heartbeats.list({ serverId });
      expect(heartbeats).toEqual([
        { slug, host: 'hc.example.com', urlSet: true, every: null, after: null, installed: false },
      ]);
      expect(await written()).toBe('0');
    },
  );
});

test.describe('push-to-deploy on php-app', () => {
  test.use({ requires: ['php-app'] });

  test(
    'Rotate replaces the key on the Server and Revoke takes it away, and no private key reaches the window',
    { tag: ['@DEPLOY-43'] },
    async ({ page, core, pick, server, mainHook }) => {
      test.setTimeout(300_000);
      // Production, so the key line (`<exe>-ci-production`, in the login's authorized_keys) is this test's alone:
      // deploy-ci.spec.ts sets up staging. Its rung is typed.
      const exe = brand.executableName;
      const comment = `${exe}-ci-production`;
      const script = `~/.${exe}/ci/deploy-production.sh`;
      const clean = () => server.sh(`sed -i '/ ${comment}$/d' ~/.ssh/authorized_keys; rm -f ${script}`);
      const keyLines = async () =>
        (await server.sh(`grep -- ' ${comment}$' ~/.ssh/authorized_keys || true`))
          .split('\n')
          .filter(Boolean);
      const noKeyInWindow = () => expect(page.locator('body')).not.toContainText('PRIVATE KEY');
      await clean();
      try {
        const project = await seedDeployProject(core, pick, {
          deploy: releasesSection(server, { build: [] }, ['production']),
        });
        await reloadApp(page);
        const { deploy } = pagesFor(page);
        await deploy.show(project.projectId);
        await deploy.openTarget('production');
        await deploy.allowRecipe();
        await deploy.tab('ci');
        await expect(page.getByTestId('deploy.ci.state')).toHaveText('Not set up');

        /** Plans with `button`, applies at the typed rung, and resolves the plan's fingerprint (empty for revoke). */
        const run = async (button: 'install' | 'rotate' | 'revoke'): Promise<string> => {
          await page.getByTestId(`deploy.ci.${button}`).click();
          await expect(page.getByTestId('deploy.ci.plan')).toBeVisible({ timeout: 60_000 });
          const fingerprint =
            button === 'revoke'
              ? ''
              : ((await page.getByTestId('deploy.ci.plan.fingerprint').textContent()) ?? '');
          await page.getByTestId('deploy.ci.plan.apply').click();
          // A rotate asks first at every level, before the rung's typed confirmation.
          if (button === 'rotate') await page.getByTestId('shell.dialog.confirm').click();
          await deploy.confirm('production');
          await expect(page.getByTestId('deploy.ci.plan')).toBeHidden({ timeout: 60_000 });
          await noKeyInWindow();
          return fingerprint;
        };

        const first = await run('install');
        expect(first).toMatch(/^SHA256:/);
        await expect(page.getByTestId('deploy.ci.fingerprint')).toHaveText(first);
        const firstKey = await mainHook('clipboardText');
        expect(firstKey).toContain('-----BEGIN OPENSSH PRIVATE KEY-----');
        const [firstLine, ...more] = await keyLines();
        expect(more).toEqual([]);

        const second = await run('rotate');
        expect(second).toMatch(/^SHA256:/);
        expect(second).not.toBe(first);
        await expect(page.getByTestId('deploy.ci.state')).toHaveText('Set up');
        await expect(page.getByTestId('deploy.ci.fingerprint')).toHaveText(second);
        const secondKey = await mainHook('clipboardText');
        expect(secondKey).toContain('-----BEGIN OPENSSH PRIVATE KEY-----');
        expect(secondKey).not.toBe(firstKey);
        // One line still, the new key's: the old key no longer gets in.
        const lines = await keyLines();
        expect(lines).toHaveLength(1);
        expect(lines[0]).not.toBe(firstLine);

        await run('revoke');
        await expect(page.getByTestId('deploy.ci.state')).toHaveText('Not set up');
        expect(await keyLines()).toEqual([]);
        expect((await server.sh(`test -e ${script} && echo there || true`)).trim()).toBe('');
      } finally {
        await clean();
      }
    },
  );
});
