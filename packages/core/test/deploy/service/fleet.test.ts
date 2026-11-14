import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import type { DeployRun, DeployRunServer } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { StageName } from '#core/applets/deploy/runner/types';
import { SECTION, serverDraft, useDeployCore, type DeployTestCore } from './core';

// The coordinated switch (deploy Phase 2 plan §3.7, WP 15.9c) through the core and the fake deploy server, with two
// Servers: prepare on every Server, one plan and one approval, preswitch on every Server, the barrier, the switch on
// every Server, Roll back all, cancel, the lock, and re-attach.

const start = useDeployCore();

/** A stage of one Server's to hold (before its first step) or fail, set once the Server exists. */
interface Pick {
  serverId: string;
  stage: StageName;
}
const picks = {
  hold: { serverId: '', stage: 'preswitch' } as Pick,
  fail: { serverId: '', stage: 'prepare' } as Pick,
  /** A Server whose next upload fails once. */
  upload: '',
};
let failStep = 'build:1';
/** The fail is the stage's watchdog firing, not a step's exit. */
let failByTimeout = false;
let gate = opened();
/** Every stage the fake played: `<serverId>:<stage>`. */
let played: string[] = [];

/** A promise to hold a stage on, and the function that lets it go. */
function opened(): { promise: Promise<void>; open: () => void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

const picked = (pick: Pick, stage: StageName, serverId: string) =>
  pick.serverId === serverId && pick.stage === stage;

/** A core whose fake server holds and fails the stages `picks` names. */
function core(): DeployTestCore {
  picks.hold = { serverId: '', stage: 'preswitch' };
  picks.fail = { serverId: '', stage: 'prepare' };
  picks.upload = '';
  failStep = 'build:1';
  failByTimeout = false;
  gate = opened();
  played = [];
  return start({
    hold: (input, serverId) => {
      played.push(`${serverId}:${input.stage}`);
      return picked(picks.hold, input.stage, serverId) ? gate.promise : null;
    },
    failAt: (input, serverId) =>
      picked(picks.fail, input.stage, serverId)
        ? { step: failStep, exitCode: 4, timeout: failByTimeout }
        : null,
    failUpload: (_input, serverId) => {
      if (picks.upload !== serverId) return false;
      picks.upload = '';
      return true;
    },
  });
}

/** web-1 (the migrate Server) and web-2 on the environment: dev runs on an `allow` rung, staging waits for approval. */
async function fleet(t: DeployTestCore, environmentKey: 'dev' | 'staging' = 'dev') {
  const { projectId, serverId } = await t.project();
  const { id: secondId } = await t.client.servers.create({
    draft: serverDraft({ name: 'web-2', host: 'web-2.example.com' }),
  });
  await t.client.projects.link({
    projectId,
    environmentKey,
    applet: 'shared',
    kind: 'server',
    targetId: secondId,
  });
  const settings = SECTION.environments[environmentKey]!;
  const servers = [{ host: 'web-1.example.com', migrate: true }, { host: 'web-2.example.com' }];
  await t.client.deploy.recipe.save({
    projectId,
    section: {
      ...SECTION,
      environments: { ...SECTION.environments, [environmentKey]: { ...settings, servers } },
    },
  });
  const env = { projectId, environmentKey };
  await t.client.deploy.recipe.approve(env);
  const folders = () => [t.server.folder(serverId, settings.path), t.server.folder(secondId, settings.path)];
  return { projectId, serverId, secondId, env, path: settings.path, folders };
}

const states = (run: DeployRun) => run.servers.map((leg) => leg.state);
const stepOf = (leg: DeployRunServer | undefined, id: string) => leg?.steps.find((s) => s.id === id);

/** Resolves once `check` holds, polling. */
async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Resolves with the run once its legs are in `wanted`. */
async function legsReach(t: DeployTestCore, deployId: string, wanted: DeployRunServer['state'][]) {
  let run: DeployRun | null = null;
  await until(async () => {
    run = await t.client.deploy.runs.get({ deployId });
    return JSON.stringify(states(run)) === JSON.stringify(wanted);
  });
  return run as unknown as DeployRun;
}

describe('a deploy to several Servers', () => {
  it('prepares on every Server, plans and approves once, migrates on one and switches every Server', async () => {
    const t = core();
    const { projectId, serverId, secondId, env, folders } = await fleet(t);
    const { deployId } = await t.client.deploy.start(env);
    const run = await t.reach(deployId, 'succeeded');
    expect(run).toMatchObject({ serverCount: 2, partial: false, serverId, live: true });
    expect(run.approvalId).toMatch(/^apr_/);
    const [web1, web2] = run.servers;
    expect(run.plan?.servers.map((s) => [s.serverId, s.migrate, s.releaseId])).toEqual([
      [serverId, true, web1?.releaseId],
      [secondId, false, web2?.releaseId],
    ]);
    expect(run.servers.map((s) => [s.serverId, s.state, s.live, s.sha])).toEqual([
      [serverId, 'succeeded', true, run.sha],
      [secondId, 'succeeded', true, run.sha],
    ]);
    // Only the migrate Server previews and runs migrations; the run's own steps are its.
    const ids = (leg: DeployRunServer | undefined) => leg?.steps.map((s) => s.id) ?? [];
    expect(ids(web1)).toEqual(expect.arrayContaining(['pretend', 'migrate']));
    expect(ids(web2)).not.toContain('pretend');
    expect(ids(web2)).not.toContain('migrate');
    expect(run.steps.map((s) => s.id)).toEqual(ids(web1));
    const [one, two] = folders();
    expect([one?.ran.size, two?.ran.size]).toEqual([2, 0]);
    expect([one?.current, two?.current]).toEqual([web1?.releaseId, web2?.releaseId]);
    expect([one?.releases[0]?.migrationsRan, two?.releases[0]?.migrationsRan]).toEqual([2, 0]);
    expect([one?.lock, two?.lock]).toEqual([null, null]);

    // Each step event names its Server but the migrate one's, and no Server switched before every beforeSwitch ended.
    const steps = t.of('deploy.run.step').filter((e) => e.deployId === deployId);
    expect(steps.some((e) => e.serverId === secondId)).toBe(true);
    expect(steps.some((e) => e.serverId !== undefined && e.serverId !== secondId)).toBe(false);
    const firstSwitch = steps.findIndex((e) => e.step.id === 'switch' && e.step.state === 'running');
    const lastBefore = steps.findLastIndex((e) => e.step.id === 'beforeSwitch:1' && e.step.state === 'ok');
    expect(lastBefore).toBeGreaterThan(-1);
    expect(firstSwitch).toBeGreaterThan(lastBefore);

    const { events } = await t.client.timeline.list({ projectId, filter: { applet: 'deploy' } });
    expect(events.map((e) => e.outcome)).toEqual(['ok', null]);
    expect(events[0]?.summary).toContain('web-1, web-2:/var/www/app-dev');
  });

  it('uploads this machine’s commit to every Server for an upload recipe (deploy Phase 2 plan PR 18)', async () => {
    const t = core();
    const { projectId, serverId, secondId, env } = await fleet(t);
    const read = await t.client.deploy.recipe.get({ projectId });
    const section = read.section ?? SECTION;
    await t.client.deploy.recipe.save({
      projectId,
      section: { ...section, recipe: { ...section.recipe, source: 'upload' } },
    });
    await t.client.deploy.recipe.approve(env);
    const root = (await t.client.projects.get({ projectId })).rootPath;
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Ada', '-c', 'user.email=ada@example.com', ...args], {
        cwd: root,
        encoding: 'utf8',
      }).trim();
    git('init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'index.php'), '<?php echo "shop";\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'Ship');
    const sha = git('rev-parse', 'HEAD');
    const { deployId } = await t.client.deploy.start(env);
    const run = await t.reach(deployId, 'succeeded');
    expect(run.servers.map((leg) => [leg.serverId, leg.sha, leg.live])).toEqual([
      [serverId, sha, true],
      [secondId, sha, true],
    ]);
    const [first, second] = [t.server.uploaded(serverId, deployId), t.server.uploaded(secondId, deployId)];
    expect(first?.length).toBeGreaterThan(0);
    expect(second?.equals(first ?? Buffer.alloc(0))).toBe(true);
    expect(run.plan?.upload).toEqual({ bytes: first?.length });
  });

  it('fails before approval when the Servers prepared different commits, and cleans up every Server', async () => {
    const t = core();
    const { env, folders } = await fleet(t);
    folders()[1]!.deploys = 7; // web-2's fake repository resolves the branch to another commit
    const { deployId } = await t.client.deploy.start(env);
    const run = await t.reach(deployId, 'failed');
    expect(run.approvalId).toBeNull();
    const [web1, web2] = run.servers;
    expect(web1?.sha).not.toBe(web2?.sha);
    expect(run.error?.message).toContain(`web-1 prepared ${web1?.sha?.slice(0, 7)}`);
    expect(run.error?.message).toContain(`web-2 prepared ${web2?.sha?.slice(0, 7)}`);
    for (const f of folders()) expect(f).toMatchObject({ lock: null, current: null, releases: [] });
  });

  it('stops the other prepares and cleans up every Server when one prepare fails', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.fail = { serverId: secondId, stage: 'prepare' };
    const { deployId } = await t.client.deploy.start(env);
    const run = await t.reach(deployId, 'failed');
    expect(run).toMatchObject({ failedStep: 'build:1', approvalId: null, partial: false });
    expect(run.error?.message).toContain('web-2');
    expect(states(run)).toEqual(['cancelled', 'failed']);
    expect(stepOf(run.servers[1], 'build:1')?.state).toBe('failed');
    for (const f of folders()) expect(f).toMatchObject({ lock: null, current: null, releases: [] });
  });

  it('switches no Server when a preswitch fails, and warns that migrations aren’t undone', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'preswitch' };
    picks.fail = { serverId: secondId, stage: 'preswitch' };
    failStep = 'beforeSwitch:1';
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['waiting', 'preswitch']);
    gate.open();
    const run = await t.reach(deployId, 'failed');
    expect(run).toMatchObject({ failedStep: 'beforeSwitch:1', live: false, partial: false });
    expect(run.plan?.warnings).toContain('migrationsNotUndone');
    expect(states(run)).toEqual(['cancelled', 'failed']);
    expect(folders()[0]?.ran.size).toBe(2);
    for (const f of folders()) expect(f).toMatchObject({ lock: null, current: null, releases: [] });
  });

  it('holds every switch until the slowest Server finished its preswitch', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'preswitch' };
    const { deployId } = await t.client.deploy.start(env);
    const held = await legsReach(t, deployId, ['waiting', 'preswitch']);
    expect(stepOf(held.servers[0], 'switch')?.state).toBe('pending');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(stepOf((await t.client.deploy.runs.get({ deployId })).servers[0], 'switch')?.state).toBe(
      'pending',
    );
    expect(folders()[0]?.current).toBeNull();
    gate.open();
    const run = await t.reach(deployId, 'succeeded');
    expect(folders().map((f) => f.current)).toEqual(run.servers.map((leg) => leg.releaseId));
  });

  it('leaves the others live when one switch fails, then rolls back all', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    const first = await t.reach((await t.client.deploy.start(env)).deployId, 'succeeded');
    picks.fail = { serverId: secondId, stage: 'switch' };
    failStep = 'health';
    const second = await t.reach((await t.client.deploy.start(env)).deployId, 'failed');
    expect(second).toMatchObject({ partial: true, failedStep: 'health' });
    expect(second.servers.map((leg) => [leg.state, leg.live])).toEqual([
      ['succeeded', true],
      ['failed', true],
    ]);
    expect((await t.client.deploy.runs.list({ projectId: env.projectId })).runs[0]).toMatchObject({
      partial: true,
      serverCount: 2,
    });

    picks.fail = { serverId: '', stage: 'switch' };
    const { deployId } = await t.client.deploy.rollback({ ...env, undoDeployId: second.deployId });
    const undo = await t.reach(deployId, 'succeeded');
    expect(undo).toMatchObject({ kind: 'rollback', serverCount: 2, releaseId: first.servers[0]?.releaseId });
    expect(undo.plan?.servers.map((s) => s.releaseId)).toEqual(first.servers.map((leg) => leg.releaseId));
    expect(folders().map((f) => f.current)).toEqual(first.servers.map((leg) => leg.releaseId));
  });

  it('returns every Server to a deploy’s releases, and refuses one that is live everywhere', async () => {
    const t = core();
    const { env, folders } = await fleet(t);
    const first = await t.reach((await t.client.deploy.start(env)).deployId, 'succeeded');
    const second = await t.reach((await t.client.deploy.start(env)).deployId, 'succeeded');
    const back = await t.client.deploy.rollback({ ...env, toDeployId: first.deployId });
    await t.reach(back.deployId, 'succeeded');
    expect(folders().map((f) => f.current)).toEqual(first.servers.map((leg) => leg.releaseId));
    await expect(t.client.deploy.rollback({ ...env, toDeployId: first.deployId })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'alreadyLive' },
    });
    const again = await t.client.deploy.rollback({ ...env, toDeployId: second.deployId });
    await t.reach(again.deployId, 'succeeded');
    expect(folders().map((f) => f.current)).toEqual(second.servers.map((leg) => leg.releaseId));
  });

  it('cancels at the barrier and cleans up every Server', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'preswitch' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['waiting', 'preswitch']);
    await t.client.deploy.cancel({ deployId });
    const run = await t.reach(deployId, 'cancelled');
    expect(run.live).toBe(false);
    expect(states(run)).toEqual(['cancelled', 'cancelled']);
    for (const f of folders()) expect(f).toMatchObject({ lock: null, current: null, releases: [] });
  });

  it('refuses to start while any of the Servers is locked, and runs no leg', async () => {
    const t = core();
    const { env, folders } = await fleet(t);
    folders()[1]!.lock = {
      deployId: 'dep_other',
      by: 'Bo',
      state: 'activating',
      since: new Date().toISOString(),
      pid: 7,
      alive: true,
      releaseId: null,
    };
    await expect(t.client.deploy.start(env)).rejects.toMatchObject({ code: 'DEPLOY_LOCKED' });
    expect(folders()[0]).toMatchObject({ lock: null, releases: [], history: [] });
    expect((await t.client.deploy.runs.list({ projectId: env.projectId })).runs).toEqual([]);
  });
});

describe('re-attaching a run on several Servers', () => {
  it('continues an approved run held at the barrier, and switches every Server', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'preswitch' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['waiting', 'preswitch']);
    const next = t.restart();
    gate.open();
    // Both preswitches end with no core following: the run waits at the barrier on the Servers.
    await until(() => folders()[1]?.lock?.waiting === true);
    expect(folders().map((f) => f.current)).toEqual([null, null]);
    const run = await next.reach(deployId, 'succeeded');
    expect(states(run)).toEqual(['succeeded', 'succeeded']);
    expect(folders().map((f) => f.current)).toEqual(run.servers.map((leg) => leg.releaseId));
  });

  it('never starts a run nobody approved: it plans again and waits (review of #263)', async () => {
    const t = core();
    const { env, folders } = await fleet(t, 'staging');
    const { deployId } = await t.client.deploy.start(env);
    await t.reach(deployId, 'awaitingApproval');
    const next = t.restart();
    const scripts = vi.spyOn(next.server, 'script');
    // The re-attach reads each prepare again, then plans again, once: each Server's switch is built once (review of #286).
    const run = await next.reach(deployId, 'awaitingApproval');
    expect(run.approvalId).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(scripts.mock.calls.filter(([input]) => input.stage === 'switch')).toHaveLength(2);
    expect(states(run)).toEqual(['prepared', 'prepared']);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(folders().map((f) => [f.lock?.state, f.current, f.history.length])).toEqual([
      ['prepared', null, 0],
      ['prepared', null, 0],
    ]);
    next.answer();
    await next.client.deploy.approve({ deployId, planHash: run.plan?.hash ?? '' });
    await next.reach(deployId, 'succeeded');
    expect(folders().every((f) => f.current !== null)).toBe(true);
  });

  it('switches no Server when a Server’s lock went while the run waited at the barrier (review of #286)', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'preswitch' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['waiting', 'preswitch']);
    const next = t.restart();
    gate.open();
    await until(() => folders()[1]?.lock?.waiting === true);
    // Overnight, a teammate breaks web-2's lock.
    folders()[1]!.lock = null;
    const run = await next.reach(deployId, 'failed');
    expect(run).toMatchObject({ live: false, partial: false });
    expect(run.error?.message).toContain('web-2');
    expect(played.filter((p) => p.endsWith(':switch'))).toEqual([]);
    for (const f of folders()) expect(f).toMatchObject({ lock: null, current: null, releases: [] });
  });

  it('follows a switch that started before the re-attach, and never starts it again', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'switch' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['succeeded', 'switching']);
    const next = t.restart();
    gate.open();
    const run = await next.reach(deployId, 'succeeded');
    expect(states(run)).toEqual(['succeeded', 'succeeded']);
    expect(played.filter((p) => p === `${secondId}:switch`)).toHaveLength(1);
    expect(folders().map((f) => f.current)).toEqual(run.servers.map((leg) => leg.releaseId));
  });

  it('never approves on a re-attach, even on an allow rung', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'prepare' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['prepared', 'preparing']);
    const next = t.restart();
    gate.open();
    const scripts = vi.spyOn(next.server, 'script');
    const run = await next.reach(deployId, 'awaitingApproval');
    expect(run.approvalId).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect((await next.client.deploy.runs.get({ deployId })).state).toBe('awaitingApproval');
    // One plan: each Server's switch stage was built once, so the stage that runs is the one hashed.
    expect(scripts.mock.calls.filter(([input]) => input.stage === 'switch')).toHaveLength(2);
    expect(folders().map((f) => f.current)).toEqual([null, null]);
  });
});

describe('stopping a run on several Servers (review of #286)', () => {
  it('records a cancel during the switch as it ended: partial, with the switched Server live', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'switch' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['succeeded', 'switching']);
    await t.client.deploy.cancel({ deployId });
    const run = await t.reach(deployId, 'cancelled');
    expect(run).toMatchObject({ live: true, partial: true });
    expect(run.servers.map((leg) => [leg.state, leg.live])).toEqual([
      ['succeeded', true],
      ['cancelled', false],
    ]);
    expect(folders()[0]?.current).toBe(run.servers[0]?.releaseId);
    expect(folders()[1]?.current).toBeNull();
  });

  it('warns that migrations aren’t undone when a cancel stops the preswitches', async () => {
    const t = core();
    const { secondId, env } = await fleet(t);
    picks.hold = { serverId: secondId, stage: 'preswitch' };
    const { deployId } = await t.client.deploy.start(env);
    await legsReach(t, deployId, ['waiting', 'preswitch']);
    await t.client.deploy.cancel({ deployId });
    const run = await t.reach(deployId, 'cancelled');
    expect(run.plan?.warnings).toContain('migrationsNotUndone');
  });

  it('fails the run, switching nothing, when a Server’s preswitch runs past its timeout', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.fail = { serverId: secondId, stage: 'preswitch' };
    failStep = 'beforeSwitch:1';
    failByTimeout = true;
    const { deployId } = await t.client.deploy.start(env);
    const run = await t.reach(deployId, 'failed');
    expect(run.error).toMatchObject({ code: 'TIMEOUT' });
    expect(run.error?.message).toContain('web-2');
    for (const f of folders()) expect(f).toMatchObject({ lock: null, current: null, releases: [] });
  });

  it('uploads every switch before any launch, trying a failed upload again', async () => {
    const t = core();
    const { secondId, env, folders } = await fleet(t);
    picks.upload = secondId;
    const run = await t.reach((await t.client.deploy.start(env)).deployId, 'succeeded');
    expect(folders().map((f) => f.current)).toEqual(run.servers.map((leg) => leg.releaseId));
  });
});
