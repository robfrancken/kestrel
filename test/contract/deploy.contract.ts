import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DEPLOY_CHECK_IDS,
  DeployLockedDataSchema,
  DeployTimelineDataSchema,
  PREVIEW_TTL_MS,
  type CoreEvents,
  type DeployProjectSection,
  type DeployRun,
  type DeployRunState,
  type ProjectEnvironment,
  type ServerDraft,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract, nextEvent } from './_harness';

// deploy.* (deploy applet design §3.8). Frozen by WP 15.1; the core answers UNSUPPORTED until WP 15.3, so every case
// is mock-only until then. Projects live in temp folders (the mock takes them as empty folders); each case links one
// Server to dev (`allow`: activation follows the plan) and staging (`confirm`: deploy.approve asks first), and approves
// both recipes (main's "Run a program?" box: the core's harness stands in for main, and the mock has none).

const UNTIL_15_3 = { mockOnly: '15.3' };

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-deploy-'));
  dirs.push(dir);
  return dir;
}

const ENVIRONMENTS: ProjectEnvironment[] = [
  { key: 'local', name: 'Local', tag: 'local' },
  { key: 'dev', name: 'Dev', tag: 'development' },
  { key: 'staging', name: 'Staging', tag: 'staging' },
  { key: 'production', name: 'Production', tag: 'production' },
];

const SERVER: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
};

/** dev and staging are linked to web-1; production has settings but no Server; local has neither. */
const SECTION: DeployProjectSection = {
  recipe: {
    strategy: 'releases',
    repository: 'git@github.com:example/app.git',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: ['composer install --no-dev --prefer-dist', 'npm ci && npm run build'],
    migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
    beforeSwitch: ['php artisan optimize'],
    afterSwitch: ['php artisan queue:restart'],
    healthCheck: { url: 'https://app.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
    timeoutMinutes: 30,
    steps: [],
  },
  environments: {
    dev: { path: '/var/www/app-dev', branch: 'main' },
    staging: { path: '/var/www/app-staging', branch: 'develop' },
    production: { path: '/var/www/app', branch: 'main' },
  },
};

/**
 * A Project with a project file and four environments, web-1 linked to dev and staging, and SECTION saved with both
 * recipes approved.
 */
async function deployable(core: CoreClient, section: DeployProjectSection | null = SECTION) {
  const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
  const projectId = project.id;
  await core.projects.writeFile({ projectId });
  await core.projects.update({ projectId, patch: { environments: ENVIRONMENTS } });
  const server = await core.servers.create({ draft: SERVER });
  for (const environmentKey of ['dev', 'staging'])
    await core.projects.link({
      projectId,
      environmentKey,
      applet: 'shared',
      kind: 'server',
      targetId: server.id,
    });
  if (section) {
    await core.deploy.recipe.save({ projectId, section });
    for (const environmentKey of ['dev', 'staging'])
      await core.deploy.recipe.approve({ projectId, environmentKey });
  }
  return {
    projectId,
    serverId: server.id,
    dev: { projectId, environmentKey: 'dev' },
    staging: { projectId, environmentKey: 'staging' },
    production: { projectId, environmentKey: 'production' },
  };
}

/** Resolves with the run once it reaches `state`, polling deploy.runs.get. */
async function reach(
  core: CoreClient,
  deployId: string,
  state: DeployRunState,
  timeoutMs = 5000,
): Promise<DeployRun> {
  const started = Date.now();
  for (;;) {
    const run = await core.deploy.runs.get({ deployId });
    if (run.state === state) return run;
    if (Date.now() - started > timeoutMs) throw new Error(`Deploy ${deployId} is ${run.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Resolves once `predicate` holds: another window's events can trail this window's responses. */
async function until(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Answers every confirm prompt this window gets; returns the unsubscribe. */
const answerConfirms = (core: CoreClient, confirmed = true): (() => void) =>
  core.on('prompt.request', (prompt) => {
    if (prompt.kind === 'confirm')
      void core.prompts.respond({ promptId: prompt.promptId, response: { kind: 'confirm', confirmed } });
  });

type Seen =
  | ({ name: 'step' } & CoreEvents['deploy.run.step'])
  | ({ name: 'output' } & CoreEvents['deploy.run.output'])
  | ({ name: 'changed' } & CoreEvents['deploy.run.changed']);

/** Records a window's deploy.run.* events in order. */
function watch(core: CoreClient): Seen[] {
  const seen: Seen[] = [];
  core.on('deploy.run.step', (p) => seen.push({ name: 'step', ...p }));
  core.on('deploy.run.output', (p) => seen.push({ name: 'output', ...p }));
  core.on('deploy.run.changed', (p) => seen.push({ name: 'changed', ...p }));
  return seen;
}

contract('deploy', ({ test }) => {
  test(
    'reads, suggests and saves the recipe in the project file',
    async ({ core }) => {
      const { projectId } = await deployable(core, null);
      expect(await core.deploy.recipe.get({ projectId })).toEqual({
        section: null,
        state: 'absent',
        error: null,
      });
      const suggested = await core.deploy.recipe.suggest({ projectId });
      expect(Object.keys(suggested.environments).sort()).toEqual(['dev', 'production', 'staging']);
      expect(suggested.recipe).toMatchObject({
        strategy: 'releases',
        keepReleases: 5,
        shared: ['.env', 'storage'],
      });
      expect(await core.deploy.recipe.get({ projectId })).toMatchObject({ state: 'absent' }); // nothing written
      const changed = nextEvent(core, 'projects.changed');
      await core.deploy.recipe.save({ projectId, section: SECTION });
      expect(await changed).toEqual({ projectId, reason: 'file' });
      expect(await core.deploy.recipe.get({ projectId })).toEqual({
        section: SECTION,
        state: 'ok',
        error: null,
      });

      const bare = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      await expect(core.deploy.recipe.save({ projectId: bare.id, section: SECTION })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noProjectFile' },
      });
    },
    UNTIL_15_3,
  );

  test(
    'refuses an invalid section, and a key the project file may not hold',
    async ({ core }) => {
      const { projectId } = await deployable(core, null);
      const environments = { staging: { path: 'relative/path' } };
      await expect(
        core.deploy.recipe.save({ projectId, section: { ...SECTION, environments } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      const recipe = { ...SECTION.recipe, build: ['echo one\necho two'] };
      await expect(
        core.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      const secret = { ...SECTION.recipe, token: 'x' };
      await expect(
        core.deploy.recipe.save({ projectId, section: { ...SECTION, recipe: secret } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect((await core.deploy.recipe.get({ projectId })).state).toBe('absent');
    },
    UNTIL_15_3,
  );

  test(
    'lists every environment with its settings, Server, problem and rung',
    async ({ core }) => {
      const { projectId, serverId, production } = await deployable(core);
      const targets = await core.deploy.targets.list({ projectId });
      expect(targets.map((t) => [t.environmentKey, t.problem, t.server?.name ?? null, t.rung.rung])).toEqual([
        ['local', 'noSettings', null, 'allow'],
        ['dev', null, 'web-1', 'allow'],
        ['staging', null, 'web-1', 'confirm'],
        ['production', 'noServer', null, 'typed'],
      ]);
      expect(targets[2]).toMatchObject({
        settings: { path: '/var/www/app-staging', branch: 'develop' },
        server: { id: serverId, name: 'web-1' },
        rung: { rung: 'confirm', source: 'default', team: null },
        lastRun: null,
      });
      for (const call of [() => core.deploy.inspect(production), () => core.deploy.start(production)])
        await expect(call()).rejects.toMatchObject({
          code: 'DEPLOY_TARGET_INVALID',
          data: { reason: 'noServer' },
        });
      const empty = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      expect((await core.deploy.targets.list({ projectId: empty.id }))[0]?.problem).toBe('noRecipe');
    },
    UNTIL_15_3,
  );

  test(
    'refuses to deploy a recipe main hasn’t approved, and asks again once it changes',
    async ({ core }) => {
      const { projectId, staging } = await deployable(core, null);
      await core.deploy.recipe.save({ projectId, section: SECTION });
      const problemOf = async (key: string) =>
        (await core.deploy.targets.list({ projectId })).find((t) => t.environmentKey === key)?.problem;
      expect(await problemOf('staging')).toBe('recipeNotApproved');
      const notApproved = { code: 'DEPLOY_TARGET_INVALID', data: { reason: 'recipeNotApproved' } };
      await expect(core.deploy.start(staging)).rejects.toMatchObject(notApproved);
      expect((await core.deploy.inspect(staging)).length).toBe(DEPLOY_CHECK_IDS.length); // checks run no recipe line

      await core.deploy.recipe.approve(staging);
      expect(await problemOf('staging')).toBeNull();
      expect(await problemOf('dev')).toBe('recipeNotApproved'); // per environment
      const { deployId } = await core.deploy.start(staging);
      await reach(core, deployId, 'awaitingApproval');
      await core.deploy.cancel({ deployId });

      const recipe = {
        ...SECTION.recipe,
        afterSwitch: ['php artisan queue:restart', 'php artisan horizon:terminate'],
      };
      await core.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
      expect(await problemOf('staging')).toBe('recipeNotApproved');
      await expect(core.deploy.start(staging)).rejects.toMatchObject(notApproved);
      await expect(
        core.deploy.recipe.approve({ projectId, environmentKey: 'production' }),
      ).rejects.toMatchObject({
        code: 'DEPLOY_TARGET_INVALID',
        data: { reason: 'noServer' },
      });
    },
    UNTIL_15_3,
  );

  test(
    'runs every read-only check, and the server starts out empty',
    async ({ core }) => {
      const { staging } = await deployable(core);
      const checks = await core.deploy.inspect(staging);
      expect(checks.map((c) => c.id)).toEqual([...DEPLOY_CHECK_IDS]);
      expect(checks.find((c) => c.id === 'lock')).toMatchObject({ status: 'ok' });
      expect(checks.find((c) => c.id === 'lock')?.lock).toBeUndefined();
      const nothing = { items: [], truncated: false };
      expect(await core.deploy.releases.list(staging)).toEqual({
        current: null,
        releases: nothing,
        history: nothing,
      });
    },
    UNTIL_15_3,
  );

  test(
    'prepares, streaming steps and output to its window only, then waits with a plan',
    async ({ core, openWindow }) => {
      const { staging } = await deployable(core);
      const mine = watch(core);
      const other = openWindow('other');
      const theirs = watch(other);
      const { deployId } = await core.deploy.start(staging);
      const run = await reach(core, deployId, 'awaitingApproval');
      expect(run).toMatchObject({
        kind: 'deploy',
        strategy: 'releases',
        branch: 'develop',
        ref: 'develop',
        live: false,
      });
      expect(run.sha).toMatch(/^[0-9a-f]{40}$/);
      expect(run.serverId).toEqual(expect.any(String));
      expect(run.steps.filter((s) => s.stage === 'prepare').every((s) => s.state === 'ok')).toBe(true);
      expect(run.steps.filter((s) => s.stage === 'activate').every((s) => s.state === 'pending')).toBe(true);

      const plan = run.plan!;
      expect(plan).toMatchObject({
        kind: 'deploy',
        ref: 'develop',
        releaseId: run.releaseId,
        previous: null,
      });
      expect(plan.commit?.sha).toBe(run.sha);
      expect(plan.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(plan.migrations.status).toBe('pending');
      const flags = plan.migrations.pending.flatMap((m) => m.statements.flatMap((s) => s.flags));
      expect(flags).toContain('drop');
      expect(plan.warnings).toContain('destructiveMigrations');
      expect(plan.steps.map((s) => s.id)).toEqual(
        run.steps.filter((s) => s.stage === 'activate').map((s) => s.id),
      );
      expect(plan.steps.find((s) => s.id === 'migrate')?.command).toBe('php artisan migrate --force');
      expect(plan.rung).toEqual({ rung: 'confirm', source: 'default', team: null });
      expect(Date.parse(plan.expiresAt) - Date.parse(plan.createdAt)).toBe(PREVIEW_TTL_MS);

      const steps = mine.flatMap((s) => (s.name === 'step' ? [s.step] : []));
      expect(steps.find((s) => s.id === 'fetch' && s.state === 'ok')).toBeDefined();
      expect(mine.some((s) => s.name === 'output' && s.stepId === 'build:1' && s.text.length > 0)).toBe(true);
      expect(mine.every((s) => (s.name === 'changed' ? s.run.deployId : s.deployId) === deployId)).toBe(true);
      await until(() => theirs.some((s) => s.name === 'changed' && s.run.state === 'awaitingApproval'));
      expect(theirs.filter((s) => s.name !== 'changed')).toEqual([]);
    },
    UNTIL_15_3,
  );

  test(
    'routes step and output events to a window that watches the run',
    async ({ core, openWindow }) => {
      const { dev } = await deployable(core);
      const watcher = openWindow('watcher');
      const seen = watch(watcher);
      const { deployId } = await core.deploy.start(dev);
      await watcher.deploy.runs.watch({ deployId });
      await reach(core, deployId, 'succeeded');
      await until(() => seen.some((s) => s.name === 'changed' && s.run.state === 'succeeded'));
      expect(seen.some((s) => s.name === 'step' && s.step.id === 'switch' && s.step.state === 'ok')).toBe(
        true,
      );
      expect(seen.some((s) => s.name === 'output')).toBe(true);
      await watcher.deploy.runs.unwatch({ deployId });
      await expect(core.deploy.runs.watch({ deployId: 'no-such-deploy' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    UNTIL_15_3,
  );

  test(
    'approves after the confirm prompt, activates, and records the timeline and notifications',
    async ({ core }) => {
      const { projectId, staging } = await deployable(core);
      const { deployId } = await core.deploy.start(staging);
      const seen = (await reach(core, deployId, 'awaitingApproval')).plan!;
      const refreshed = await core.deploy.refreshPlan({ deployId });
      expect(Date.parse(refreshed.expiresAt) - Date.parse(refreshed.createdAt)).toBe(PREVIEW_TTL_MS);
      expect(refreshed.hash).not.toBe(seen.hash);
      // The plan the user saw is no longer the one that would run.
      await expect(core.deploy.approve({ deployId, planHash: seen.hash })).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { riskClass: 'deploy', target: 'web-1:/var/www/app-staging', reason: 'mismatch' },
      });
      const approval = { deployId, planHash: refreshed.hash };

      const decline = answerConfirms(core, false);
      await expect(core.deploy.approve(approval)).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
      decline();
      expect((await core.deploy.runs.get({ deployId })).state).toBe('awaitingApproval');

      const accept = answerConfirms(core);
      const { approvalId } = await core.deploy.approve(approval);
      accept();
      const run = await reach(core, deployId, 'succeeded');
      expect(run).toMatchObject({ approvalId, live: true, failedStep: null });
      expect(run.steps.every((s) => s.state === 'ok')).toBe(true);
      await expect(core.deploy.approve(approval)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notWaiting' },
      });
      expect((await core.deploy.releases.list(staging)).current).toBe(run.releaseId);

      const { events } = await core.timeline.list({
        projectId,
        filter: { applet: 'deploy', kind: 'deploy' },
      });
      expect(events.map((e) => [e.targetRef, e.outcome])).toEqual([
        [deployId, 'ok'],
        [deployId, null],
      ]);
      expect(DeployTimelineDataSchema.parse(events[0]!.data)).toMatchObject({
        deployId,
        approvalId,
        server: 'web-1',
      });
      const titles = (await core.notifications.list())
        .filter((n) => n.applet === 'deploy')
        .map((n) => n.title);
      expect(titles).toEqual([
        expect.stringMatching(/finished$/),
        expect.stringMatching(/ready for your approval$/),
      ]);
    },
    UNTIL_15_3,
  );

  test(
    'goes on to activation by itself on an allow rung',
    async ({ core }) => {
      const { dev, projectId } = await deployable(core);
      const { deployId } = await core.deploy.start(dev);
      const run = await reach(core, deployId, 'succeeded');
      expect(run.approvalId).not.toBeNull();
      expect(run.plan?.rung.rung).toBe('allow');
      const targets = await core.deploy.targets.list({ projectId });
      expect(targets.find((t) => t.environmentKey === 'dev')?.lastRun).toMatchObject({
        deployId,
        state: 'succeeded',
      });
    },
    UNTIL_15_3,
  );

  test(
    'discards a waiting deploy and cancels a running one, releasing the lock',
    async ({ core }) => {
      const { staging, dev } = await deployable(core);
      const waiting = await core.deploy.start(staging);
      await reach(core, waiting.deployId, 'awaitingApproval');
      await core.deploy.cancel(waiting);
      expect((await core.deploy.runs.get(waiting)).state).toBe('discarded');
      await expect(core.deploy.cancel(waiting)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'alreadyFinished' },
      });
      await expect(core.deploy.refreshPlan(waiting)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notWaiting' },
      });
      expect((await core.deploy.inspect(staging)).find((c) => c.id === 'lock')?.status).toBe('ok');
      expect((await core.deploy.releases.list(staging)).releases).toEqual({ items: [], truncated: false });

      const running = await core.deploy.start(dev);
      await core.deploy.cancel(running);
      const run = await core.deploy.runs.get(running);
      expect(run).toMatchObject({ state: 'cancelled', live: false });
      expect(run.steps.some((s) => s.state === 'cancelled')).toBe(true);
      expect(run.steps.some((s) => s.state === 'running' || s.state === 'pending')).toBe(false);
      expect((await core.deploy.releases.list(dev)).history.items[0]).toMatchObject({
        deployId: running.deployId,
        outcome: 'cancelled',
      });
    },
    UNTIL_15_3,
  );

  test(
    'refuses a second deploy while the first holds the lock, and a lock break by anyone but its owner',
    async ({ core }) => {
      const { staging } = await deployable(core);
      const refused = (reason: string) => ({ code: 'INVALID_INPUT', data: { reason } });
      await expect(core.deploy.lock.break({ ...staging, deployId: 'nobody' })).rejects.toMatchObject(
        refused('notLocked'),
      );
      const first = await core.deploy.start(staging);
      // Still preparing: there is no plan to approve yet.
      await expect(core.deploy.approve({ ...first, planHash: '0'.repeat(64) })).rejects.toMatchObject(
        refused('notWaiting'),
      );
      const locked: unknown = await core.deploy.start(staging).catch((error: unknown) => error);
      expect(locked).toMatchObject({
        code: 'DEPLOY_LOCKED',
        data: { reason: 'locked', deployId: first.deployId, state: 'preparing' },
      });
      expect(DeployLockedDataSchema.safeParse((locked as { data?: unknown }).data).success).toBe(true);
      await expect(core.deploy.lock.break({ ...staging, deployId: 'someone-else' })).rejects.toMatchObject(
        refused('lockOwnerMismatch'),
      );
      // The owner's lock isn't breakable while it prepares.
      await expect(core.deploy.lock.break({ ...staging, ...first })).rejects.toMatchObject(
        refused('lockNotBreakable'),
      );
      await reach(core, first.deployId, 'awaitingApproval');
      const lock = (await core.deploy.inspect(staging)).find((c) => c.id === 'lock');
      expect(lock).toMatchObject({ status: 'warn', lock: { deployId: first.deployId, state: 'prepared' } });
      await core.deploy.cancel(first);
    },
    UNTIL_15_3,
  );

  test(
    'rolls back to a kept release, warning when the release it leaves ran migrations',
    async ({ core }) => {
      const { dev } = await deployable(core);
      for (let n = 0; n < 2; n++) await reach(core, (await core.deploy.start(dev)).deployId, 'succeeded');
      const listed = await core.deploy.releases.list(dev);
      const { current } = listed;
      const releases = listed.releases.items;
      const history = listed.history.items;
      expect(releases.map((r) => r.current)).toEqual([true, false]);
      expect(current).toBe(releases[0]!.releaseId);
      expect(releases[1]!.migrationsRan).toBe(2); // the first deploy ran both migrations
      expect(history.map((h) => h.outcome)).toEqual(['succeeded', 'succeeded']);

      const back = await core.deploy.rollback({ ...dev, releaseId: releases[1]!.releaseId });
      const run = await reach(core, back.deployId, 'succeeded');
      expect(run).toMatchObject({ kind: 'rollback', releaseId: releases[1]!.releaseId, live: true });
      expect(run.plan).toMatchObject({ kind: 'rollback', previous: { releaseId: releases[0]!.releaseId } });
      expect(run.plan?.warnings).not.toContain('migrationsNotUndone');
      const after = await core.deploy.releases.list(dev);
      expect(after.current).toBe(releases[1]!.releaseId);
      expect(after.history.items[0]).toMatchObject({
        deployId: back.deployId,
        kind: 'rollback',
        outcome: 'succeeded',
      });

      const forward = await core.deploy.rollback({ ...dev, releaseId: releases[0]!.releaseId });
      expect((await reach(core, forward.deployId, 'succeeded')).plan?.warnings).toContain(
        'migrationsNotUndone',
      );
      await expect(core.deploy.rollback({ ...dev, releaseId: releases[0]!.releaseId })).rejects.toMatchObject(
        {
          code: 'INVALID_INPUT',
          data: { reason: 'alreadyLive' },
        },
      );
      await expect(
        core.deploy.rollback({ ...dev, releaseId: '20200101-000000-abcdef0' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'releaseMissing' } });
    },
    UNTIL_15_3,
  );

  test(
    'pages the run list newest first',
    async ({ core }) => {
      const { projectId, dev } = await deployable(core);
      const ids: string[] = [];
      for (let n = 0; n < 3; n++) {
        const { deployId } = await core.deploy.start(dev);
        await reach(core, deployId, 'succeeded');
        ids.unshift(deployId);
      }
      const first = await core.deploy.runs.list({ projectId, limit: 2 });
      expect(first.runs.map((r) => r.deployId)).toEqual(ids.slice(0, 2));
      expect(first.nextCursor).not.toBeNull();
      const second = await core.deploy.runs.list({ projectId, limit: 2, cursor: first.nextCursor! });
      expect(second).toEqual({ runs: [expect.objectContaining({ deployId: ids[2] })], nextCursor: null });
      expect((await core.deploy.runs.list({ projectId, environmentKey: 'staging' })).runs).toEqual([]);
      await expect(core.deploy.runs.list({ projectId, cursor: 'no-such-deploy' })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'cursorExpired' },
      });
      await expect(core.deploy.runs.get({ deployId: 'no-such-deploy' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    UNTIL_15_3,
  );

  test(
    'serves a finished run’s log from a byte offset',
    async ({ core }) => {
      const { dev } = await deployable(core);
      const { deployId } = await core.deploy.start(dev);
      await reach(core, deployId, 'succeeded');
      const whole = await core.deploy.runs.log({ deployId, offset: 0 });
      const bytes = Buffer.from(whole.text, 'utf8');
      expect(whole).toMatchObject({ complete: true, nextOffset: bytes.length });
      expect(whole.text).toContain('php artisan migrate --force');
      const tail = await core.deploy.runs.log({ deployId, offset: 10 });
      expect(tail.text).toBe(bytes.subarray(10).toString('utf8'));
      expect(await core.deploy.runs.log({ deployId, offset: whole.nextOffset })).toEqual({
        text: '',
        nextOffset: whole.nextOffset,
        complete: true,
      });
    },
    UNTIL_15_3,
  );
});
