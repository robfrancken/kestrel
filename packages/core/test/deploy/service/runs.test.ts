import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  DeployTimelineDataSchema,
  PREVIEW_TTL_MS,
  type DeployRun,
  type PromptRequest,
} from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SECTION, useDeployCore, type DeployTestCore } from './core';

// Deploys, rollbacks and their runs through the core and the fake deploy server (deploy applet design §3.4–§3.9):
// stages, plans and their approval, failures, cancel, the lock, re-attach, the timeline and notifications.

const start = useDeployCore();

async function deployable(t: DeployTestCore, file?: Record<string, unknown>) {
  const ids = await t.project(file);
  for (const environmentKey of ['dev', 'staging'])
    await t.client.deploy.recipe.approve({ projectId: ids.projectId, environmentKey });
  return {
    ...ids,
    dev: { projectId: ids.projectId, environmentKey: 'dev' },
    staging: { projectId: ids.projectId, environmentKey: 'staging' },
  };
}

const stepStates = (run: DeployRun) => Object.fromEntries(run.steps.map((s) => [s.id, s.state]));

/** Answers the window's confirm prompt `prompt` by hand. */
const respond = (t: DeployTestCore, prompt: PromptRequest | undefined, confirmed: boolean) =>
  t.client.prompts.respond({
    promptId: prompt?.promptId ?? '',
    response: {
      kind: 'confirm',
      confirmed,
      ...(prompt?.kind === 'confirm' && prompt.typed ? { typedText: prompt.typed.expected } : {}),
    },
  });

describe('deploy.start on an allow rung', () => {
  it('prepares, plans and activates by itself, and leaves the run, the server, the timeline and a notification', async () => {
    const t = start();
    const { projectId, serverId, dev } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'succeeded');
    expect(run).toMatchObject({ kind: 'deploy', branch: 'main', ref: 'main', live: true, failedStep: null });
    expect(run.approvalId).toMatch(/^apr_/);
    expect(run.steps.every((s) => s.state === 'ok' && s.durationMs !== null)).toBe(true);
    expect(run.plan).toMatchObject({ rung: { rung: 'allow' }, releaseId: run.releaseId });

    const folder = t.server.folder(serverId, '/var/www/app-dev');
    expect(folder).toMatchObject({ current: run.releaseId, lock: null });
    expect(folder.history[0]).toMatchObject({ deployId, outcome: 'succeeded', kind: 'deploy' });

    const steps = t.of('deploy.run.step').filter((e) => e.deployId === deployId);
    expect(steps.some((e) => e.step.id === 'switch' && e.step.state === 'ok')).toBe(true);
    expect(t.of('deploy.run.output').some((e) => e.stepId === 'build:1' && e.text.includes('composer'))).toBe(
      true,
    );
    expect(t.of('deploy.run.changed').at(-1)?.run).toMatchObject({
      deployId,
      state: 'succeeded',
      live: true,
    });

    const { events } = await t.client.timeline.list({ projectId, filter: { applet: 'deploy' } });
    expect(events.map((e) => [e.kind, e.outcome, e.targetRef])).toEqual([
      ['deploy', 'ok', deployId],
      ['deploy', null, deployId],
    ]);
    expect(DeployTimelineDataSchema.parse(events[0]?.data)).toMatchObject({
      deployId,
      server: 'web-1',
      migrations: { count: 2, destructive: 1 },
    });
    const notes = (await t.client.notifications.list()).filter((n) => n.applet === 'deploy');
    expect(notes.map((n) => [n.level, n.title])).toEqual([['success', 'Deploy to shop · Dev finished']]);
    expect(notes[0]?.link).toContain('deploy/openDeploy');
  });

  it('keeps nothing of the output in the store: steps, plan hash and migrations without bindings', async () => {
    const t = start();
    const { dev } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'succeeded');
    const stored = t.store.deployRuns.get(deployId);
    expect(stored?.planHash).toBe(run.plan?.hash);
    expect(stored?.migrations?.pending.flatMap((m) => m.statements.map((s) => s.bindings))).toEqual([[], []]);
    expect(JSON.parse(stored?.recipe ?? '{}')).toMatchObject({ build: SECTION.recipe.build });
  });
});

describe('the plan and its approval', () => {
  it('waits on a confirm rung with a plan bound to the stage it starts, and asks for exactly that plan', async () => {
    const t = start();
    const { staging } = await deployable(t);
    const { deployId } = await t.client.deploy.start(staging);
    const run = await t.reach(deployId, 'awaitingApproval');
    const plan = run.plan!;
    expect(plan).toMatchObject({
      kind: 'deploy',
      ref: 'develop',
      previous: null,
      recipeChanged: null,
      rung: { rung: 'confirm', source: 'default', team: null },
      serverReaches: ['github.com:22', 'repo.packagist.org', 'registry.npmjs.org'],
      migrations: { status: 'pending', driver: 'mysql', tableMissing: true },
    });
    expect(plan.warnings).toEqual(['destructiveMigrations']);
    expect(plan.migrations.pending.map((m) => m.statements[0]?.flags)).toEqual([[], ['drop']]);
    expect(plan.steps.map((s) => s.id)).toEqual([
      'migrate',
      'beforeSwitch:1',
      'switch',
      'afterSwitch:1',
      'health',
      'prune',
      'unlock',
    ]);
    expect(Date.parse(plan.expiresAt) - Date.parse(plan.createdAt)).toBe(PREVIEW_TTL_MS);
    expect(stepStates(run)).toMatchObject({ fetch: 'ok', pretend: 'ok', migrate: 'pending' });
    expect((await t.client.notifications.list())[0]?.title).toBe(
      'Deploy to shop · Staging is ready for your approval',
    );

    await expect(t.client.deploy.approve({ deployId, planHash: '0'.repeat(64) })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch', target: 'web-1:/var/www/app-staging' },
    });
    t.answer(false);
    await expect(t.client.deploy.approve({ deployId, planHash: plan.hash })).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    expect((await t.client.deploy.runs.get({ deployId })).state).toBe('awaitingApproval');
    t.answer(true);
    const { approvalId } = await t.client.deploy.approve({ deployId, planHash: plan.hash });
    const prompt = t.prompts.at(-1);
    expect(prompt).toMatchObject({ kind: 'confirm', applet: 'deploy', riskClass: 'deploy', rung: 'confirm' });
    expect(prompt?.kind === 'confirm' && prompt.summary).toBe(
      `deploy develop@${run.sha!.slice(0, 7)} · 1 commit · migrations 2 (drop 1) · web-1:/var/www/app-staging`,
    );
    expect(await t.reach(deployId, 'succeeded')).toMatchObject({ approvalId, live: true });
  });

  it('refuses to approve a run whose environment now deploys to another Server or path', async () => {
    const t = start();
    const { projectId, staging } = await deployable(t);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    const environments = {
      ...SECTION.environments,
      staging: { path: '/srv/app-staging', branch: 'develop' },
    };
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, environments } });
    await t.client.deploy.recipe.approve(staging);
    t.answer(true);
    await expect(t.client.deploy.approve({ deployId, planHash: plan.hash })).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
    expect(t.prompts).toEqual([]);
    expect((await t.client.deploy.runs.get({ deployId })).state).toBe('awaitingApproval');
  });

  it('refreshes a plan with a new hash, and discards a run whose lock is gone', async () => {
    const t = start();
    const { serverId, staging } = await deployable(t);
    const { deployId } = await t.client.deploy.start(staging);
    const seen = (await t.reach(deployId, 'awaitingApproval')).plan!;
    const refreshed = await t.client.deploy.refreshPlan({ deployId });
    expect(refreshed.hash).not.toBe(seen.hash);
    expect((await t.client.deploy.runs.get({ deployId })).plan?.hash).toBe(refreshed.hash);
    t.server.folder(serverId, '/var/www/app-staging').lock = null;
    await expect(t.client.deploy.refreshPlan({ deployId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notWaiting' },
    });
    expect((await t.client.deploy.runs.get({ deployId })).state).toBe('discarded');
  });

  it('asks at the typed rung at least when the migration preview failed, and says so', async () => {
    const t = start({ previewError: 'SQLSTATE[HY000] [2002] Connection refused' });
    const { staging } = await deployable(t);
    const { deployId } = await t.client.deploy.start(staging);
    const plan = (await t.reach(deployId, 'awaitingApproval')).plan!;
    expect(plan.migrations).toMatchObject({
      status: 'failed',
      error: 'SQLSTATE[HY000] [2002] Connection refused',
    });
    expect(plan.warnings).toContain('noMigrationPreview');
    expect(plan.rung).toEqual({ rung: 'typed', source: 'default', team: null });
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: plan.hash });
    expect(t.prompts.at(-1)).toMatchObject({ rung: 'typed', typed: { expected: 'staging' } });
    await t.reach(deployId, 'succeeded');
  });

  it('says what changed in the recipe since this machine’s last deploy, and which release is live', async () => {
    const t = start();
    const { projectId, dev, staging } = await deployable(t);
    t.answer(true);
    const first = (await t.client.deploy.start(staging)).deployId;
    await t.client.deploy.approve({
      deployId: first,
      planHash: (await t.reach(first, 'awaitingApproval')).plan!.hash,
    });
    const live = await t.reach(first, 'succeeded');
    const recipe = {
      ...SECTION.recipe,
      afterSwitch: ['php artisan queue:restart', 'php artisan horizon:terminate'],
    };
    await t.client.deploy.recipe.save({ projectId, section: { ...SECTION, recipe } });
    await expect(t.client.deploy.start(staging)).rejects.toMatchObject({
      data: { reason: 'recipeNotApproved' },
    });
    await t.client.deploy.recipe.approve(staging);
    await t.client.deploy.recipe.approve(dev);
    const second = (await t.client.deploy.start({ ...staging, ref: 'main' })).deployId;
    const plan = (await t.reach(second, 'awaitingApproval')).plan!;
    expect(plan.previous).toEqual({ releaseId: live.releaseId, sha: live.sha });
    expect(plan.warnings).toEqual(expect.arrayContaining(['notEnvironmentBranch', 'recipeChanged']));
    expect(plan.recipeChanged?.diff).toContain('+    "php artisan horizon:terminate"');
    expect(plan.migrations.status).toBe('none');
  });
});

describe('failures, cancel and the lock', () => {
  it('names a failed step with its exit code and tail, removes the release and notifies', async () => {
    const t = start({
      failAt: (input) => (input.stage === 'prepare' ? { step: 'build:2', exitCode: 2 } : null),
    });
    const { serverId, dev } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'failed');
    expect(run).toMatchObject({
      failedStep: 'build:2',
      live: false,
      error: { code: 'TOOL_FAILED', message: 'build:2 exited with code 2' },
    });
    expect(run.failedTail).toContain('build:2 failed');
    expect(stepStates(run)).toMatchObject({
      'build:1': 'ok',
      'build:2': 'failed',
      pretend: 'skipped',
      switch: 'skipped',
    });
    const folder = t.server.folder(serverId, '/var/www/app-dev');
    expect(folder).toMatchObject({ releases: [], lock: null, current: null });
    expect(folder.history[0]).toMatchObject({ deployId, outcome: 'failed' });
    expect((await t.client.notifications.list())[0]).toMatchObject({
      level: 'error',
      title: "Deploy to shop · Dev failed at 'build 2'",
    });
  });

  it('refuses a deploy while another machine holds the lock, but not over an abandoned prepared deploy', async () => {
    const t = start();
    const { serverId, staging } = await deployable(t);
    const folder = t.server.folder(serverId, '/var/www/app-staging');
    const lock = {
      deployId: 'dep_other',
      by: 'Ben',
      since: new Date().toISOString(),
      pid: 7,
      alive: true,
      releaseId: null,
    };
    folder.lock = { ...lock, state: 'activating' };
    await expect(t.client.deploy.start(staging)).rejects.toMatchObject({
      code: 'DEPLOY_LOCKED',
      data: { reason: 'locked', deployId: 'dep_other', by: 'Ben', state: 'activating' },
      hint: 'Wait for that deploy to finish, or break the lock if it was abandoned.',
    });
    expect((await t.client.deploy.runs.list({ projectId: staging.projectId })).runs).toEqual([]);
    folder.lock = { ...lock, state: 'prepared', since: new Date(Date.now() - 31 * 60 * 1000).toISOString() };
    const checks = await t.client.deploy.inspect(staging);
    expect(checks.find((c) => c.id === 'lock')).toMatchObject({
      status: 'warn',
      lock: { deployId: 'dep_other', breakable: true },
    });
    // The fake's lock step doesn't discard it as stage.sh does, so the stage ends `locked`.
    const { deployId } = await t.client.deploy.start(staging);
    const run = await t.reach(deployId, 'failed');
    expect(run.error).toMatchObject({ code: 'DEPLOY_LOCKED' });
  });

  it('refuses a deploy while the other strategy holds the path, even abandoned, and never breaks its lock', async () => {
    const t = start();
    const { serverId, staging } = await deployable(t);
    const folder = t.server.folder(serverId, '/var/www/app-staging');
    // A script deploy (or one from before #173) left its lock in the folder the releases strategy doesn't own.
    folder.otherLock = {
      deployId: 'dep_other',
      by: 'Ben',
      state: 'prepared',
      since: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      pid: 7,
      alive: false,
      releaseId: null,
    };
    // Its hint never offers a break: the Checks tab can't break the other strategy's lock.
    await expect(t.client.deploy.start(staging)).rejects.toMatchObject({
      code: 'DEPLOY_LOCKED',
      data: { reason: 'locked', deployId: 'dep_other', by: 'Ben', state: 'prepared' },
      hint: 'Wait for that deploy to finish. It uses the other strategy or an earlier version, so its lock can’t be broken here: if it was abandoned, remove the lock folder the Lock check names.',
    });
    expect((await t.client.deploy.runs.list({ projectId: staging.projectId })).runs).toEqual([]);
    const lock = (await t.client.deploy.inspect(staging)).find((c) => c.id === 'lock');
    expect(lock).toMatchObject({ status: 'warn' });
    expect(lock?.lock).toBeUndefined();
    t.answer(true);
    await expect(t.client.deploy.lock.break({ ...staging, deployId: 'dep_other' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notLocked' },
    });
    expect(folder.otherLock).toMatchObject({ deployId: 'dep_other' });
  });

  it('breaks an abandoned lock on the write rung, with the lock as its preview', async () => {
    const t = start();
    const { serverId, staging } = await deployable(t);
    const folder = t.server.folder(serverId, '/var/www/app-staging');
    folder.lock = {
      deployId: 'dep_other',
      by: 'Ben',
      state: 'preparing',
      since: new Date().toISOString(),
      pid: 7,
      alive: false,
      releaseId: null,
    };
    t.answer(true);
    await t.client.deploy.lock.break({ ...staging, deployId: 'dep_other' });
    expect(t.prompts.at(-1)).toMatchObject({ riskClass: 'write', target: 'web-1:/var/www/app-staging' });
    expect(folder.lock).toBeNull();
  });

  it('keeps the lock and its release when an activation lands between the last read and the cleanup', async () => {
    const t = start();
    const { serverId, staging } = await deployable(t);
    const folder = t.server.folder(serverId, '/var/www/app-staging');
    const releaseId = '20261020-104212-a1b2c3d';
    folder.releases = [
      {
        releaseId,
        sha: null,
        branch: 'develop',
        deployId: 'dep_other',
        by: 'Ben',
        preparedAt: new Date().toISOString(),
        activatedAt: null,
        migrationsRan: 0,
      },
    ];
    folder.lock = {
      deployId: 'dep_other',
      by: 'Ben',
      state: 'prepared',
      since: new Date(Date.now() - 31 * 60 * 1000).toISOString(),
      pid: 7,
      alive: false,
      releaseId,
    };
    // The break reads the server twice (before and after its prompt); the other machine's activate lands right after
    // the second read, rewriting the lock as stage.sh does.
    const read = t.server.runner.read.bind(t.server.runner);
    let reads = 0;
    t.server.runner.read = async (input) => {
      const state = await read(input);
      if (++reads === 2 && folder.lock)
        Object.assign(folder.lock, { state: 'activating', since: new Date().toISOString(), alive: true });
      return state;
    };
    t.answer(true);
    await expect(t.client.deploy.lock.break({ ...staging, deployId: 'dep_other' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'lockNotBreakable' },
    });
    expect(folder.lock).toMatchObject({ deployId: 'dep_other', state: 'activating' });
    expect(folder.releases.map((r) => r.releaseId)).toEqual([releaseId]);
  });

  it('refuses the break when the deploy was approved and activated while the break prompt was open', async () => {
    const t = start({ stepMs: 40 });
    const { serverId, staging } = await deployable(t);
    const folder = t.server.folder(serverId, '/var/www/app-staging');
    const { deployId } = await t.client.deploy.start(staging);
    const waiting = await t.reach(deployId, 'awaitingApproval');
    // Its prepared lock looks abandoned to another window: no process, and 31 minutes old.
    if (folder.lock === null) throw new Error('No lock');
    expect(folder.lock).toMatchObject({ deployId, state: 'prepared', alive: false });
    folder.lock.since = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    const breaking = t.client.deploy.lock.break({ ...staging, deployId });
    await vi.waitFor(() => expect(t.prompts).toHaveLength(1));
    // Meanwhile the deploy is approved and activates.
    const approving = t.client.deploy.approve({ deployId, planHash: waiting.plan?.hash ?? '' });
    await vi.waitFor(() => expect(t.prompts).toHaveLength(2));
    await respond(t, t.prompts[1], true);
    await approving;
    await vi.waitFor(() => expect(folder.lock?.state).toBe('activating'));
    await respond(t, t.prompts[0], true);
    await expect(breaking).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'lockNotBreakable' },
    });
    expect((await t.reach(deployId, 'succeeded')).live).toBe(true);
  });

  it('cancels a preparing deploy (the release goes, the lock is free) and discards a waiting one', async () => {
    const t = start({ stepMs: 20 });
    const { serverId, dev, staging } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    await t.client.deploy.cancel({ deployId });
    const run = await t.client.deploy.runs.get({ deployId });
    expect(run).toMatchObject({ state: 'cancelled', live: false });
    expect(run.steps.some((s) => s.state === 'cancelled')).toBe(true);
    expect(t.server.folder(serverId, '/var/www/app-dev')).toMatchObject({ releases: [], lock: null });

    const waiting = (await t.client.deploy.start(staging)).deployId;
    await t.reach(waiting, 'awaitingApproval');
    await t.client.deploy.cancel({ deployId: waiting });
    expect((await t.client.deploy.runs.get({ deployId: waiting })).state).toBe('discarded');
    expect(t.server.folder(serverId, '/var/www/app-staging')).toMatchObject({
      releases: [],
      lock: null,
      history: [],
    });
    await expect(t.client.deploy.cancel({ deployId: waiting })).rejects.toMatchObject({
      data: { reason: 'alreadyFinished' },
    });
  });
});

describe('the script strategy and rollbacks', () => {
  it('runs a script recipe’s steps in place after one approval, and keeps no releases', async () => {
    const t = start();
    const recipe = { strategy: 'script', steps: ['git pull --ff-only', 'php artisan migrate --force'] };
    const { dev } = await deployable(t, { deploy: { recipe, environments: SECTION.environments } });
    expect(t.programs.at(-1)?.recipe?.commands).toEqual(recipe.steps);
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'succeeded');
    expect(run.steps.map((s) => s.id)).toEqual(['lock', 'steps:1', 'steps:2', 'unlock']);
    expect(run.plan).toMatchObject({ commit: null, releaseId: null, migrations: { status: 'notPreviewed' } });
    await expect(t.client.deploy.releases.list(dev)).rejects.toMatchObject({
      data: { reason: 'noReleases' },
    });
  });

  it('rolls back to a kept release after its own approval', async () => {
    const t = start();
    const { dev } = await deployable(t);
    for (let n = 0; n < 2; n++) await t.reach((await t.client.deploy.start(dev)).deployId, 'succeeded');
    const { releases } = await t.client.deploy.releases.list(dev);
    const back = await t.client.deploy.rollback({ ...dev, releaseId: releases.items[1]!.releaseId });
    const run = await t.reach(back.deployId, 'succeeded');
    expect(run).toMatchObject({ kind: 'rollback', releaseId: releases.items[1]!.releaseId, live: true });
    expect(run.plan?.steps.map((s) => s.id)).toEqual(['lock', 'switch', 'afterSwitch:1', 'health', 'unlock']);
    expect((await t.client.deploy.releases.list(dev)).current).toBe(releases.items[1]!.releaseId);
  });
});

describe('re-attach (DEPLOY-11)', () => {
  it('follows again at the byte offset after a dropped connection', async () => {
    const t = start({ stepMs: 15 });
    const { dev } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    await new Promise((resolve) => setTimeout(resolve, 40));
    t.server.drop(deployId);
    const run = await t.reach(deployId, 'succeeded', 10_000);
    expect(run.steps.every((s) => s.state === 'ok')).toBe(true);
  });

  it('marks a run detached after a restart, and re-attaches on deploy.runs.get', async () => {
    const first = start({ stepMs: 15 });
    const { staging } = await deployable(first);
    const { deployId } = await first.client.deploy.start(staging);
    const t = first.restart();
    const listed = await t.client.deploy.runs.list({ projectId: staging.projectId });
    expect(listed.runs.map((r) => [r.deployId, r.state])).toEqual([[deployId, 'detached']]);
    const run = await t.reach(deployId, 'awaitingApproval');
    expect(run.plan?.migrations.status).toBe('pending');
    t.answer(true);
    await t.client.deploy.approve({ deployId, planHash: run.plan!.hash });
    expect(await t.reach(deployId, 'succeeded')).toMatchObject({ live: true });
  });

  it('keeps a run detached, with the error, when the server has no record of it', async () => {
    const first = start();
    const { dev } = await deployable(first);
    const { deployId } = await first.client.deploy.start(dev);
    await first.reach(deployId, 'succeeded');
    first.store.deployRuns.put({
      ...first.store.deployRuns.get(deployId)!,
      run: {
        ...first.store.deployRuns.get(deployId)!.run,
        deployId: 'dep_lost',
        state: 'running',
        approvalId: null,
      },
    });
    const t = first.restart();
    expect(await t.client.deploy.runs.get({ deployId: 'dep_lost' })).toMatchObject({
      state: 'detached',
      error: { code: 'NOT_FOUND' },
    });
  });
});

describe('runs.list, runs.log and windows', () => {
  it('serves the log by byte offset, whole characters only', async () => {
    const t = start();
    const { dev } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    await t.reach(deployId, 'succeeded');
    const whole = await t.client.deploy.runs.log({ deployId, offset: 0 });
    expect(whole.complete).toBe(true);
    expect(whole.text).toContain('$ php artisan migrate --force');
    expect(await t.client.deploy.runs.log({ deployId, offset: whole.nextOffset })).toEqual({
      text: '',
      nextOffset: whole.nextOffset,
      complete: true,
    });
  });

  it('routes output to watching windows only, and not after unwatch', async () => {
    const t = start({ stepMs: 15 });
    const { dev } = await deployable(t);
    const [transport, port] = (await import('@suite/rpc')).createMemoryPair();
    t.core.connect(port);
    const other = (await import('@suite/rpc')).createCoreClient(transport, { windowId: 'w2' });
    const seen: string[] = [];
    other.on('deploy.run.output', (e) => seen.push(e.deployId));
    const { deployId } = await t.client.deploy.start(dev);
    await other.deploy.runs.watch({ deployId });
    await t.reach(deployId, 'succeeded');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((id) => id === deployId)).toBe(true);
    await expect(other.deploy.runs.watch({ deployId: 'dep_nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('prunes a Project’s runs to deploy.historyLimit', async () => {
    const t = start();
    const { projectId, dev } = await deployable(t);
    await t.client.settings.set({ key: 'deploy.historyLimit', value: 10 });
    for (let n = 0; n < 11; n++) await t.reach((await t.client.deploy.start(dev)).deployId, 'succeeded');
    expect((await t.client.deploy.runs.list({ projectId, limit: 50 })).runs).toHaveLength(10);
  });
});

// Review of #263: until WP 15.9b reads one Server of several, a `serverId` that isn't the environment's one Server is
// refused rather than read from the only Server.
describe('Phase 2 fields the core doesn’t take yet, refused rather than ignored', () => {
  it('refuses a Server that isn’t the environment’s on the reads, the lock break and the log', async () => {
    const t = start();
    const { dev, serverId } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    await t.reach(deployId, 'succeeded');
    const other = { ...dev, serverId: 'srv_not_linked' };
    const notLinked = { code: 'NOT_FOUND', data: { reason: 'notLinked' } };
    await expect(t.client.deploy.inspect(other)).rejects.toMatchObject(notLinked);
    await expect(t.client.deploy.releases.list(other)).rejects.toMatchObject(notLinked);
    await expect(t.client.deploy.lock.break({ ...other, deployId })).rejects.toMatchObject(notLinked);
    await expect(
      t.client.deploy.runs.log({ deployId, offset: 0, serverId: 'srv_not_linked' }),
    ).rejects.toMatchObject(notLinked);
    // The environment's own Server is still fine.
    expect((await t.client.deploy.releases.list({ ...dev, serverId })).releases.items).toHaveLength(1);
    expect((await t.client.deploy.runs.log({ deployId, offset: 0, serverId })).complete).toBe(true);
  });
});

// The upload source (deploy Phase 2 plan PR 18, DEPLOY-29; Q7: off unless the recipe says `upload`): this machine's
// commit goes up as git's archive of it, and prepare unpacks it in place of a fetch on the Server.
describe('the upload source', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();

  /** A deployable Project whose recipe uploads, its folder a git repository with one commit on main. */
  async function uploading(t: DeployTestCore) {
    const ids = await deployable(t, {
      deploy: { ...SECTION, recipe: { ...SECTION.recipe, source: 'upload' } },
    });
    git(ids.root, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(ids.root, 'index.php'), '<?php echo "committed";\n');
    git(ids.root, 'add', '-A');
    git(ids.root, 'commit', '-q', '--no-gpg-sign', '-m', 'Ship the shop');
    return { ...ids, sha: git(ids.root, 'rev-parse', 'HEAD') };
  }

  /** The member names of an archive the fake Server received. */
  const names = (archive: Buffer | undefined): string[] => {
    const file = path.join(tmpdir(), `received-${Math.random().toString(36).slice(2)}.tar`);
    writeFileSync(file, archive ?? Buffer.alloc(0));
    try {
      return execFileSync('tar', ['-tf', file], { encoding: 'utf8' }).trim().split('\n').sort();
    } finally {
      rmSync(file, { force: true });
    }
  };

  it('uploads this machine’s commit instead of fetching, and the plan shows its size', async () => {
    const t = start();
    const { dev, serverId, sha, root } = await uploading(t);
    // What the working tree has and the commit doesn't never goes up.
    writeFileSync(path.join(root, 'index.php'), '<?php echo "not committed";\n');
    writeFileSync(path.join(root, 'untracked.txt'), 'never uploaded\n');
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'succeeded');
    expect(run.sha).toBe(sha);
    expect(run.commitSubject).toBe('Ship the shop');
    expect(run.steps.map((step) => step.id)).toEqual(
      expect.arrayContaining(['lock', 'upload', 'shared', 'build:1']),
    );
    expect(run.steps.map((step) => step.id)).not.toContain('fetch');
    expect(run.steps.map((step) => step.id)).not.toContain('checkout');
    expect(stepStates(run)['upload']).toBe('ok');
    const archive = t.server.uploaded(serverId, deployId);
    expect(names(archive)).toContain('index.php');
    expect(names(archive)).not.toContain('untracked.txt');
    expect(run.plan?.upload).toEqual({ bytes: archive?.length });
    // The Server reaches no git host: nothing is fetched there.
    expect(run.plan?.serverReaches).not.toContain('github.com:22');
  });

  it('never uploads for a recipe that fetches: the source is off unless the recipe says upload', async () => {
    const t = start();
    const { dev, serverId } = await deployable(t);
    const { deployId } = await t.client.deploy.start(dev);
    const run = await t.reach(deployId, 'succeeded');
    expect(t.server.uploaded(serverId, deployId)).toBeUndefined();
    expect(run.plan?.upload).toBeNull();
    expect(stepStates(run)).toMatchObject({ fetch: 'ok', checkout: 'ok' });
  });

  // The security review of #299: a cancel stops an upload that is still going, however large.
  it('stops the upload when the run is cancelled', async () => {
    let onUpload: (deployId: string) => void = () => undefined;
    const held = new Promise<string>((resolve) => (onUpload = resolve));
    const t = start({ holdUpload: (deployId) => (onUpload(deployId), new Promise<void>(() => undefined)) });
    const { dev, serverId } = await uploading(t);
    const started = t.client.deploy.start(dev);
    const deployId = await held;
    await t.client.deploy.cancel({ deployId });
    await expect(started).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(t.server.uploaded(serverId, deployId)).toBeUndefined();
  });

  it('refuses a ref this machine’s repository doesn’t have, before anything reaches the Server', async () => {
    const t = start();
    const { dev, projectId, serverId } = await uploading(t);
    await expect(t.client.deploy.start({ ...dev, ref: 'feature/nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await t.client.deploy.runs.list({ projectId })).runs).toEqual([]);
    expect(t.server.folder(serverId, '/var/www/app-dev').lock).toBeNull();
  });
});
