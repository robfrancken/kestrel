import type { DeployEnvironmentServer, DeployRunServer, ServerDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { SECTION, serverDraft, useDeployCore, type DeployTestCore } from './core';

// Environments with several Servers (deploy Phase 2 plan §3.7, WP 15.9b): which Servers an environment deploys to and
// which one migrates, the `servers` list matched to the links by host, one Server of several read by id, a recipe
// approval that covers every Server, the records of a run's legs, and this machine's newest runs across Projects.

const start = useDeployCore();

const DEV_PATH = SECTION.environments['dev']?.path ?? '';
const RELEASE = '20261023-100000-aaaaaaa';

/** The Project with web-1, and a second Server linked to dev; `servers` goes in dev's settings when given. */
async function fleet(
  t: DeployTestCore,
  options: { servers?: DeployEnvironmentServer[]; second?: Partial<ServerDraft> } = {},
) {
  const { projectId, serverId } = await t.project();
  const { id: secondId } = await t.client.servers.create({
    draft: serverDraft({ name: 'web-2', host: 'web-2.example.com', ...options.second }),
  });
  await t.client.projects.link({
    projectId,
    environmentKey: 'dev',
    applet: 'shared',
    kind: 'server',
    targetId: secondId,
  });
  if (options.servers) await listServers(t, projectId, options.servers);
  return {
    projectId,
    serverId,
    secondId,
    dev: { projectId, environmentKey: 'dev' },
    staging: { projectId, environmentKey: 'staging' },
  };
}

/** Saves dev's `servers` list in the project file. */
const listServers = (t: DeployTestCore, projectId: string, servers: DeployEnvironmentServer[]) =>
  t.client.deploy.recipe.save({
    projectId,
    section: {
      ...SECTION,
      environments: { ...SECTION.environments, dev: { ...SECTION.environments['dev']!, servers } },
    },
  });

const targetOf = async (t: DeployTestCore, projectId: string, environmentKey: string) =>
  (await t.client.deploy.targets.list({ projectId })).find((x) => x.environmentKey === environmentKey);

const leg = (serverId: string, serverName: string, migrate: boolean): DeployRunServer => ({
  serverId,
  serverName,
  migrate,
  state: 'succeeded',
  releaseId: RELEASE,
  previousReleaseId: null,
  sha: 'a'.repeat(40),
  failedStep: null,
  revertedTo: null,
  live: true,
  steps: [],
});

describe('an environment’s Servers', () => {
  it('lists every linked Server, the migrate one first, and keeps `server` as the migrate one', async () => {
    const t = start();
    // Without a `servers` list, the first Server by name migrates.
    const { projectId, serverId, secondId } = await fleet(t, {
      second: { name: 'app-1', host: 'app-1.example.com' },
    });
    const dev = await targetOf(t, projectId, 'dev');
    expect(dev).toMatchObject({ problem: 'recipeNotApproved', server: { id: secondId, name: 'app-1' } });
    expect(dev?.servers).toEqual([
      { id: secondId, name: 'app-1', host: 'app-1.example.com', migrate: true },
      { id: serverId, name: 'web-1', host: 'web-1.example.com', migrate: false },
    ]);
    // The list names the migrate Server, its host matched whatever its case.
    await listServers(t, projectId, [
      { host: 'app-1.example.com' },
      { host: 'WEB-1.Example.COM', migrate: true },
    ]);
    const listed = await targetOf(t, projectId, 'dev');
    expect(listed?.server).toEqual({ id: serverId, name: 'web-1' });
    expect(listed?.servers.map((s) => [s.name, s.migrate])).toEqual([
      ['web-1', true],
      ['app-1', false],
    ]);
    expect((await targetOf(t, projectId, 'staging'))?.servers).toEqual([
      { id: serverId, name: 'web-1', host: 'web-1.example.com', migrate: true },
    ]);
  });

  it('refuses a `servers` list the links don’t match, and no longer refuses several Servers', async () => {
    const t = start();
    const { projectId } = await fleet(t);
    expect((await targetOf(t, projectId, 'dev'))?.problem).toBe('recipeNotApproved');
    await listServers(t, projectId, [{ host: 'web-1.example.com' }]);
    expect((await targetOf(t, projectId, 'dev'))?.problem).toBe('serverNotListed');
    await listServers(t, projectId, [
      { host: 'web-1.example.com' },
      { host: 'web-2.example.com' },
      { host: 'web-3.example.com' },
    ]);
    expect((await targetOf(t, projectId, 'dev'))?.problem).toBe('serverMissing');
    await expect(t.client.deploy.inspect({ projectId, environmentKey: 'dev' })).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'serverMissing' },
    });
  });

  it('approves the recipe for every Server it runs on, and asks again when a Server joins', async () => {
    const t = start();
    const { projectId, dev } = await fleet(t, {
      servers: [{ host: 'web-1.example.com', migrate: true }, { host: 'web-2.example.com' }],
    });
    await t.client.deploy.recipe.approve(dev);
    expect(t.programs.at(-1)?.recipe?.server).toBe('web-1, web-2');
    expect((await targetOf(t, projectId, 'dev'))?.problem).toBeNull();

    const { id: thirdId } = await t.client.servers.create({
      draft: serverDraft({ name: 'web-3', host: 'web-3.example.com' }),
    });
    await t.client.projects.link({ ...dev, applet: 'shared', kind: 'server', targetId: thirdId });
    await listServers(t, projectId, [
      { host: 'web-1.example.com', migrate: true },
      { host: 'web-2.example.com' },
      { host: 'web-3.example.com' },
    ]);
    expect((await targetOf(t, projectId, 'dev'))?.problem).toBe('recipeNotApproved');
  });

  it('won’t deploy to several Servers before the coordinated switch (WP 15.9c)', async () => {
    const t = start();
    const { dev } = await fleet(t);
    await t.client.deploy.recipe.approve(dev);
    await expect(t.client.deploy.start(dev)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(t.client.deploy.rollback({ ...dev, releaseId: RELEASE })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});

describe('one Server of several, by id', () => {
  it('checks, lists releases and breaks a lock on the Server asked for, the migrate one by default', async () => {
    const t = start();
    const { secondId, dev, staging } = await fleet(t, {
      servers: [{ host: 'web-1.example.com', migrate: true }, { host: 'web-2.example.com' }],
    });
    const ssh = async (serverIdAsked?: string) =>
      (await t.client.deploy.inspect({ ...dev, ...(serverIdAsked ? { serverId: serverIdAsked } : {}) })).find(
        (c) => c.id === 'ssh',
      )?.detail;
    expect(await ssh()).toBe('Connected to web-1');
    expect(await ssh(secondId)).toBe('Connected to web-2');

    const second = t.server.folder(secondId, DEV_PATH);
    second.releases.unshift({
      releaseId: RELEASE,
      sha: 'a'.repeat(40),
      branch: 'main',
      deployId: 'dep_x',
      by: 'Ana',
      preparedAt: null,
      activatedAt: null,
      migrationsRan: 0,
    });
    second.current = RELEASE;
    expect((await t.client.deploy.releases.list({ ...dev, serverId: secondId })).current).toBe(RELEASE);
    expect((await t.client.deploy.releases.list(dev)).current).toBeNull();

    second.lock = {
      deployId: 'dep_x',
      by: 'Ana',
      state: 'activating',
      since: '2026-10-23T10:00:00.000Z',
      pid: 7,
      alive: false,
      releaseId: null,
    };
    await expect(t.client.deploy.lock.break({ ...dev, deployId: 'dep_x' })).rejects.toMatchObject({
      data: { reason: 'notLocked' },
    });
    t.answer();
    await t.client.deploy.lock.break({ ...dev, serverId: secondId, deployId: 'dep_x' });
    expect(second.lock).toBeNull();

    for (const call of [
      () => t.client.deploy.inspect({ ...staging, serverId: secondId }),
      () => t.client.deploy.releases.list({ ...dev, serverId: 'srv_unknown' }),
      () => t.client.deploy.lock.break({ ...dev, serverId: 'srv_unknown', deployId: 'dep_x' }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });
  });

  it('reads the log of each Server a run went to, and keeps a leg once its Server is gone', async () => {
    const t = start();
    const { projectId, serverId, dev } = await t.project().then(async (ids) => {
      await t.client.deploy.recipe.approve({ projectId: ids.projectId, environmentKey: 'dev' });
      return { ...ids, dev: { projectId: ids.projectId, environmentKey: 'dev' } };
    });
    const { deployId } = await t.client.deploy.start(dev);
    await t.reach(deployId, 'succeeded');
    const { id: secondId } = await t.client.servers.create({
      draft: serverDraft({ name: 'web-2', host: 'web-2.example.com' }),
    });
    // A run whose legs went to web-1 and web-2, as WP 15.9c records it.
    const row = t.store.deployRuns.get(deployId)!;
    t.store.deployRuns.put({
      ...row,
      run: {
        ...row.run,
        serverCount: 2,
        servers: [leg(serverId, 'web-1', true), leg(secondId, 'web-2', false)],
      },
    });
    t.server.folder(secondId, DEV_PATH).logs.set(deployId, 'from web-2\n');
    expect((await t.client.deploy.runs.log({ deployId, offset: 0, serverId: secondId })).text).toBe(
      'from web-2\n',
    );
    expect((await t.client.deploy.runs.log({ deployId, offset: 0 })).text).not.toBe('from web-2\n');
    await expect(
      t.client.deploy.runs.log({ deployId, offset: 0, serverId: 'srv_unknown' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notLinked' } });

    await t.client.servers.remove({ id: secondId });
    const run = await t.client.deploy.runs.get({ deployId });
    expect(run).toMatchObject({
      serverCount: 2,
      servers: [{ serverId }, { serverId: null, serverName: 'web-2' }],
    });
    expect((await t.client.deploy.runs.list({ projectId })).runs[0]).toMatchObject({ serverCount: 2 });
  });
});

describe('deploy.runs.recent', () => {
  it('lists this machine’s newest runs across Projects', async () => {
    const t = start();
    const runs: string[] = [];
    for (let n = 0; n < 2; n++) {
      const { projectId } = await t.project();
      const dev = { projectId, environmentKey: 'dev' };
      await t.client.deploy.recipe.approve(dev);
      const { deployId } = await t.client.deploy.start(dev);
      await t.reach(deployId, 'succeeded');
      runs.push(deployId);
    }
    expect((await t.client.deploy.runs.recent({ limit: 5 })).runs.map((r) => r.deployId)).toEqual([
      runs[1],
      runs[0],
    ]);
    expect((await t.client.deploy.runs.recent({ limit: 1 })).runs.map((r) => r.deployId)).toEqual([runs[1]]);
  });
});
