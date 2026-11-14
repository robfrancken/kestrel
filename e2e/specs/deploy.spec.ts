import { readFileSync } from 'node:fs';

import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  DEPLOY_SECRET,
  DeployServer,
  FIXTURE_REPOSITORY,
  latestRun,
  releasesSection,
  seedDeployProject,
} from '../seed/deploy';
import { recordedMessageBoxes, stubMessageBoxes } from './helpers';

// Deploy applet design §5, "e2e scenarios" (WP 15.6), against the test environment's php-app container over SSH: link
// it as a Server and deploy to staging; a production deploy of a commit adding a migration, approved by typing, and its
// rollback; cancel during a slow build; a failing build step; a deploy to a locked path. Two more cover the Phase 1
// requirements the six leave out: the `script` strategy (DEPLOY-5) and the `.env` secret a step prints, masked on the
// server (DEPLOY-14, in the failing build). Each test deploys its own branch of /srv/git/app.git to its own
// /srv/deploy/<id>-<environment>, so tests never share a lock (seed/deploy.ts). Main's "Run a program?" box, which
// allows a recipe's commands on this machine (the coordinator's change to D3), is answered Run.

const COMPOSER_INSTALL = 'composer install --no-dev --no-interaction --prefer-dist --no-progress';

/** A migration that creates one table and drops another: the plan flags the drop. */
const ADD_COUPONS = [
  '<?php',
  'use Illuminate\\Database\\Migrations\\Migration;',
  'use Illuminate\\Database\\Schema\\Blueprint;',
  'use Illuminate\\Support\\Facades\\Schema;',
  'return new class extends Migration {',
  '    public function up(): void {',
  "        Schema::create('coupons', function (Blueprint $table) { $table->id(); $table->string('code'); });",
  "        Schema::dropIfExists('legacy_sessions');",
  '    }',
  '};',
  '',
].join('\n');

// The test's slice of php-app, set up once the app is (so a test without php-app is skipped first), with main's boxes
// answered Run, and removed after the test.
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
  'links php-app as a Server, saves a recipe, runs the checks and deploys to staging',
  { tag: ['@DEPLOY-1', '@DEPLOY-2', '@DEPLOY-3', '@DEPLOY-4', '@DEPLOY-7', '@DEPLOY-8'] },
  async ({ page, core, pick, app, server }) => {
    test.setTimeout(300_000);
    const project = await seedDeployProject(core, pick, { link: false });
    await reloadApp(page);
    const { deploy, prompts } = pagesFor(page);
    await deploy.show(project.projectId);
    await expect(deploy.sidebarTarget('staging')).toBeVisible();
    await expect(deploy.sidebarTarget('production')).toBeVisible();
    await deploy.openTarget('staging');

    // No recipe yet: Create recipe suggests one from the folder; the user says where staging fetches from and goes.
    await deploy.empty('noRecipe.action').click();
    await expect(deploy.recipeField('suggested')).toBeVisible();
    await deploy.recipeField('repository').fill(FIXTURE_REPOSITORY);
    await deploy.recipeField('build').fill('echo "built $DEPLOY_COMMIT"');
    await deploy.recipeField('health').click();
    await deploy.recipeField('healthUrl').fill(server.healthUrl('staging'));
    await deploy.recipeField('env.staging.path').fill(server.path('staging'));
    await deploy.recipeField('env.staging.branch').fill(server.branch);
    await deploy.saveRecipe();
    const saved = JSON.parse(readFileSync(project.projectFile, 'utf8')) as {
      deploy: { recipe: Record<string, unknown>; environments: Record<string, unknown> };
    };
    expect(saved.deploy.recipe).toMatchObject({
      strategy: 'releases',
      repository: FIXTURE_REPOSITORY,
      build: ['echo "built $DEPLOY_COMMIT"'],
      healthCheck: { url: server.healthUrl('staging') },
    });
    expect(saved.deploy.environments['staging']).toEqual({
      path: server.path('staging'),
      branch: server.branch,
    });

    // No Server yet: Link server… opens the Project page, where Staging's empty Server row offers Link one.
    await deploy.empty('noServer.action').click();
    await page.getByTestId('projects.overview.linkOne.staging.shared.server').click();
    await page.getByTestId(`projects.overview.linkTarget.staging.${project.serverId}`).click();
    await expect(page.getByTestId(`projects.overview.link.shared.server.${project.serverId}`)).toBeVisible();
    await page.getByTestId('projects.overview').press('Escape');
    await expect(page.getByTestId('projects.overview')).toBeHidden();

    // Nothing runs on the server until main's box allows the recipe: it lists what the server fetches, the URL it
    // checks and every command.
    await deploy.allowRecipe();
    const boxes = await recordedMessageBoxes(app);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.message).toContain('shop · Staging');
    expect(boxes[0]?.detail).toContain(`"${FIXTURE_REPOSITORY}"`);
    expect(boxes[0]?.detail).toContain(`"${server.healthUrl('staging')}"`);
    expect(boxes[0]?.detail).toContain('built $DEPLOY_COMMIT');

    // The first connection asks to trust php-app's host key; the read-only checks then pass.
    await deploy.runChecks();
    await prompts.answerHostKey('acceptAndSave');
    // The checks that pass fold into one line (UI design pass, board OrbChecks).
    await deploy.showPassingChecks();
    for (const id of ['ssh', 'git', 'repository', 'lock']) await expect(deploy.check(id)).toBeVisible();

    // Deploy: prepare streams its steps to a plan, staging confirms, and the release goes live.
    await deploy.startDeploy();
    await deploy.expectPlan();
    // The plan page folds the steps so far and the build log away.
    await deploy.showPlanDetails();
    await expect(deploy.step('fetch')).toHaveAttribute('data-state', 'ok');
    await expect(deploy.step('build:1')).toContainText('echo "built $DEPLOY_COMMIT"');
    const prepared = await latestRun(core, project.projectId, 'staging');
    await expect(deploy.log).toContainText(`built ${prepared.sha ?? ''}`);
    await expect(deploy.planPart('rung')).toHaveText('Deploys here: confirm (default)');
    await deploy.approve();
    await deploy.expectState('Succeeded');
    await expect(deploy.step('switch')).toHaveAttribute('data-state', 'ok');
    await expect(deploy.step('health')).toHaveAttribute('data-state', 'ok');

    // Releases shows it as current, and on the server `current` points to it.
    const run = await latestRun(core, project.projectId, 'staging');
    expect(run.releaseId).not.toBeNull();
    await deploy.back();
    await deploy.tab('releases');
    await expect(deploy.release(run.releaseId ?? '')).toContainText('Current');
    expect(await server.current('staging')).toBe(run.releaseId);
  },
);

test(
  'deploys a migration to production with typed approval, lists it in the timeline, and rolls it back',
  { tag: ['@DEPLOY-4', '@DEPLOY-6', '@DEPLOY-7', '@DEPLOY-10', '@DEPLOY-13'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(480_000);
    await server.prepareShared('production');
    const project = await seedDeployProject(core, pick, {
      deploy: releasesSection(
        server,
        {
          shared: ['.env', 'database/database.sqlite', 'database/second.sqlite'],
          build: [COMPOSER_INSTALL],
          migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
          healthCheck: { url: server.healthUrl('production'), expectStatus: 200, timeoutSeconds: 30 },
        },
        ['production'],
      ),
    });
    await reloadApp(page);
    const { deploy, timeline } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('production');
    await deploy.allowRecipe();

    // The first release runs the fixture's own migrations; production asks for its key.
    await deploy.startDeploy();
    await deploy.expectPlan(240_000);
    await expect(deploy.planPart('migrations')).toContainText('Run 2 database migrations');
    await expect(deploy.planPart('rung')).toHaveText('Deploys here: type to confirm (default)');
    await deploy.approve('production');
    await deploy.expectState('Succeeded');
    const first = await latestRun(core, project.projectId, 'production');

    // A commit adding a migration: the plan shows its SQL with the drop flagged, first, before anything is live.
    await server.commit('Add coupons', {
      'database/migrations/2026_10_21_000000_add_coupons.php': ADD_COUPONS,
    });
    await deploy.back();
    await deploy.startDeploy();
    await deploy.expectPlan(240_000);
    await expect(deploy.planPart('migrations')).toContainText('Run 1 database migration');
    await expect(deploy.planPart('migrations')).toContainText('1 destructive');
    await deploy.showPlanDetails();
    await expect(deploy.planPart('commit')).toContainText('Add coupons');
    await deploy.showPlanSql();
    await expect(deploy.statement(0)).toContainText('drop table if exists "legacy_sessions"');
    await expect(deploy.statement(1)).toContainText('create table "coupons"');
    await expect(deploy.warning('destructiveMigrations')).toBeVisible();
    expect(await server.current('production')).toBe(first.releaseId);
    await deploy.approve('production');
    await deploy.expectState('Succeeded');
    const second = await latestRun(core, project.projectId, 'production');
    expect(await server.current('production')).toBe(second.releaseId);

    // The Project timeline lists the deploy and the approvals, and Show in timeline opens it there.
    const { events } = await core.timeline.list({
      projectId: project.projectId,
      filter: { applet: 'deploy' },
    });
    const entry = events.find((event) => event.kind === 'deploy' && event.targetRef === second.deployId);
    expect(entry).toBeDefined();
    const approvals = events.filter(
      (event) => event.kind === 'approval' && event.environmentKey === 'production',
    );
    expect(approvals.length).toBeGreaterThanOrEqual(2);
    await deploy.back();
    await deploy.showTimeline();
    await expect(timeline.entry(entry?.id ?? '')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(timeline.root).toBeHidden();

    // Roll back to the first release: its own plan warns that the migrations stay, and it asks for the key again.
    await deploy.rollBackTo(first.releaseId ?? '');
    await deploy.expectPlan();
    await expect(deploy.plan).toContainText(`Roll Production back to ${first.releaseId ?? ''}`);
    await expect(deploy.warning('migrationsNotUndone')).toBeVisible();
    await deploy.approve('production');
    await deploy.expectState('Succeeded');
    expect(await server.current('production')).toBe(first.releaseId);
    const rollback = await latestRun(core, project.projectId, 'production');
    expect(rollback.kind).toBe('rollback');
    await deploy.back();
    await deploy.tab('releases');
    await expect(deploy.release(first.releaseId ?? '')).toContainText('Live');
    await deploy.showHistory();
    await expect(deploy.historyEntry(rollback.deployId)).toContainText('Rollback');
  },
);

test(
  'cancels a deploy during a slow build: its release goes, the lock is free and current stays',
  { tag: ['@DEPLOY-9'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(300_000);
    const project = await seedDeployProject(core, pick, {
      deploy: releasesSection(server, { build: ['test ! -f slow.txt || sleep 30'] }),
    });
    await reloadApp(page);
    const { deploy } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.startDeploy();
    await deploy.expectPlan();
    await deploy.approve();
    await deploy.expectState('Succeeded');
    const live = await latestRun(core, project.projectId, 'staging');

    // A commit that makes the build sleep; cancel while it does.
    await server.commit('Slow build', { 'slow.txt': 'sleep\n' });
    await deploy.back();
    await deploy.startDeploy();
    await expect(deploy.step('build:1')).toHaveAttribute('data-state', 'running', { timeout: 120_000 });
    await deploy.cancel.click();
    await deploy.expectState('Cancelled', 60_000);
    await expect.poll(() => server.releases('staging')).toEqual([live.releaseId]);
    await expect.poll(() => server.locked('staging')).toBe(false);
    expect(await server.current('staging')).toBe(live.releaseId);
  },
);

test(
  'a failing build step names its step, exit code and last lines, masks the .env secret, and notifies',
  { tag: ['@DEPLOY-8', '@DEPLOY-13', '@DEPLOY-14'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(300_000);
    await server.prepareShared('staging');
    const project = await seedDeployProject(core, pick, {
      deploy: releasesSection(server, {
        shared: ['.env'],
        build: ['grep DB_PASSWORD .env', 'echo "about to fail"; echo boom >&2; exit 7'],
      }),
    });
    await reloadApp(page);
    const { deploy } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.startDeploy();
    await deploy.expectState('Failed');
    await expect(deploy.failure).toContainText('Failed at Build 2');
    await expect(deploy.failure).toContainText('exit code 7');
    await expect(deploy.failedTail).toContainText('boom');
    await expect(deploy.step('build:1')).toHaveAttribute('data-state', 'ok');
    await expect(deploy.step('build:2')).toHaveAttribute('data-state', 'failed');

    // The secret the first step printed was masked on the server: neither the log nor the record holds it.
    await expect(deploy.log).toContainText('DB_PASSWORD=****');
    await expect(deploy.log).not.toContainText(DEPLOY_SECRET);
    const run = await latestRun(core, project.projectId, 'staging');
    expect(run.failedTail).not.toContain(DEPLOY_SECRET);
    const log = await core.deploy.runs.log({ deployId: run.deployId, offset: 0 });
    expect(log.text).toContain('DB_PASSWORD=****');
    expect(log.text).not.toContain(DEPLOY_SECRET);

    // Nothing went live, and the in-app notifications say where it failed.
    expect(await server.current('staging')).toBeNull();
    await page.getByTestId('shell.nav.notifications').click();
    await expect(page.getByTestId('notifications.popover')).toContainText("failed at 'build 2'");
  },
);

test(
  'a deploy to a path another machine has locked names the owner, and the abandoned lock can be broken',
  { tag: ['@DEPLOY-12'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(300_000);
    const project = await seedDeployProject(core, pick, {
      deploy: releasesSection(server, { build: ['echo built'] }),
    });
    await server.seedLock('staging', 'Bo');
    await reloadApp(page);
    const { deploy, shell } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();

    // DEPLOY_LOCKED: nothing starts, and the toast names who holds the lock.
    await deploy.startDeploy();
    await expect(shell.toast('Another deploy holds the server lock: Bo')).toBeVisible({ timeout: 60_000 });
    await deploy.closeSheet();
    expect(await server.locked('staging')).toBe(true);

    // Its owner is gone, so Checks offers Clear stale deploy lock, which staging confirms.
    await deploy.runChecks();
    await expect(deploy.check('lock')).toContainText('Held by Bo (going live)', { timeout: 60_000 });
    await deploy.breakLock.click();
    await expect(page.getByTestId('projects.confirm')).toBeVisible();
    await page.getByTestId('projects.confirm.run').click();
    await expect.poll(() => server.locked('staging')).toBe(false);
    await expect(deploy.breakLock).toBeHidden();

    // The path deploys again.
    await deploy.startDeploy();
    await deploy.expectPlan();
    await deploy.approve();
    await deploy.expectState('Succeeded');
  },
);

test(
  'the script strategy runs its steps in place',
  { tag: ['@DEPLOY-5'] },
  async ({ page, core, pick, server }) => {
    test.setTimeout(240_000);
    await server.cloneInto('staging');
    await server.commit('Script change', { 'notes/script.txt': 'pulled\n' });
    const project = await seedDeployProject(core, pick, {
      deploy: {
        recipe: { strategy: 'script', steps: ['git pull --ff-only', 'pwd', 'ls public'] },
        environments: { staging: { path: server.path('staging'), branch: server.branch } },
      },
    });
    await reloadApp(page);
    const { deploy } = pagesFor(page);
    await deploy.show(project.projectId);
    await deploy.openTarget('staging');
    await deploy.allowRecipe();
    await deploy.startDeploy();
    await deploy.expectPlan();
    await deploy.approve();
    await deploy.expectState('Succeeded');
    for (const id of ['steps:1', 'steps:2', 'steps:3'])
      await expect(deploy.step(id)).toHaveAttribute('data-state', 'ok');
    await expect(deploy.log).toContainText(server.path('staging'));
    expect(await server.exists('staging', 'notes/script.txt')).toBe(true);
    // The lock and the run history live in the checkout's .git: the working tree shows nothing new.
    expect(await server.gitStatus('staging')).toBe('');
  },
);
