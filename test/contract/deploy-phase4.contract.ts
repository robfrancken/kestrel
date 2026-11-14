import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DeployCiTimelineDataSchema, DeployLogSourceIdSchema, SshCiKeyLineSchema } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, beforeAll, expect } from 'vitest';

import { createTestDeployServer, useTestDeployBackend } from '../../packages/core/test/deploy/test-server';
import { chosenFolder, contract } from './_harness';

// deploy.smoke.*, deploy.logs.*, deploy.audit.*, deploy.backups.*, deploy.heartbeats.* and deploy.ci.* (deploy Phase 4
// plan §3, §5.2). Frozen by deploy Phase 4's contract PR (2.36.0). The core rejects every method UNSUPPORTED until the
// Phase 4 PR that builds it, so each case runs on the mock only until then: 15.26 (push-to-deploy, PR 10). Smoke checks
// (15.22, PR 2), the logs (15.23, PR 4), the audit (15.24, PR 6), backups (15.25, PR 7) and heartbeats (15.25, PR 9)
// run on both. Each case links one Server to a Project's dev environment, whose recipe has a site, a worker and the
// scheduler, as in deploy-server.contract.ts.

const dirs: string[] = [];
beforeAll(() => {
  useTestDeployBackend(createTestDeployServer());
});
afterAll(() => {
  useTestDeployBackend(null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function linked(core: CoreClient) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-deploy-phase4-'));
  dirs.push(dir);
  const { id: projectId } = await core.projects.create({ rootPath: await chosenFolder(core, dir) });
  await core.projects.writeFile({ projectId });
  await core.projects.update({
    projectId,
    patch: { environments: [{ key: 'dev', name: 'Dev', tag: 'development' }] },
  });
  const server = await core.servers.create({
    draft: {
      name: 'web-1',
      host: 'web-1.example.com',
      port: 22,
      user: 'deploy',
      auth: 'agent',
      keyPath: null,
      jumpHosts: [],
      environment: 'development',
      color: null,
      secretPolicy: 'store',
    },
  });
  const dev = { projectId, environmentKey: 'dev' };
  await core.projects.link({ ...dev, applet: 'shared', kind: 'server', targetId: server.id });
  await core.deploy.recipe.save({
    projectId,
    section: {
      recipe: {
        strategy: 'releases',
        repository: 'git@github.com:example/app.git',
        php: '8.3',
        keepReleases: 5,
        shared: ['.env', 'storage'],
        build: [],
        beforeSwitch: [],
        afterSwitch: [],
        healthCheck: null,
        timeoutMinutes: 30,
        steps: [],
        smoke: {
          checks: [
            {
              id: 'users',
              name: 'Users answer',
              kind: 'sql',
              sql: 'select count(*) from users',
              expect: 'rows',
            },
          ],
        },
      },
      environments: {
        dev: {
          path: '/var/www/app-dev',
          site: { domains: ['dev.app.example.com'], tls: 'none', clientMaxBodySize: '64m' },
          workers: [{ name: 'queue', command: 'php artisan queue:work --tries=3', processes: 2 }],
          schedule: true,
        },
      },
    },
  });
  await core.deploy.recipe.approve(dev);
  return { dev, serverId: server.id };
}

/** Answers every confirm prompt this window gets; returns the unsubscribe. */
const answerConfirms = (core: CoreClient): (() => void) =>
  core.on('prompt.request', (prompt) => {
    if (prompt.kind === 'confirm')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: {
          kind: 'confirm',
          confirmed: true,
          ...(prompt.typed ? { typedText: prompt.typed.expected } : {}),
        },
      });
  });

contract('deploy-phase4', ({ test }) => {
  test('keeps the smoke checks in the recipe, and knows no run or deploy it didn’t make', async ({
    core,
  }) => {
    const { dev } = await linked(core);
    const { section } = await core.deploy.recipe.get({ projectId: dev.projectId });
    expect(section?.recipe.smoke?.checks.map((check) => check.id)).toEqual(['users']);
    expect(await core.deploy.smoke.list(dev)).toEqual({ runs: [] });
    await expect(core.deploy.smoke.run({ deployId: 'dep_nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.deploy.smoke.get({ smokeRunId: 'smoke_nope' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('asks for the recipe again once an environment runs its smoke checks after each deploy (2.38.0)', async ({
    core,
  }) => {
    const { dev } = await linked(core);
    const problem = async () =>
      (await core.deploy.targets.list({ projectId: dev.projectId })).find((t) => t.environmentKey === 'dev')
        ?.problem;
    await core.deploy.recipe.approve(dev);
    expect(await problem()).toBeNull();
    const { section } = await core.deploy.recipe.get({ projectId: dev.projectId });
    const settings = { ...section!.environments['dev']!, smokeAfterDeploy: true };
    await core.deploy.recipe.save({
      projectId: dev.projectId,
      section: { ...section!, environments: { ...section!.environments, dev: settings } },
    });
    expect(await problem()).toBe('recipeNotApproved');
    await core.deploy.recipe.approve(dev);
    expect(await problem()).toBeNull();
  });

  test('lists an environment’s log sources by id, reads the app’s log bounded, and refuses a source it doesn’t have', async ({
    core,
  }) => {
    const { dev } = await linked(core);
    const { sources } = await core.deploy.logs.sources(dev);
    expect(sources.map((source) => source.id)).toEqual(
      expect.arrayContaining(['app', 'nginxAccess', 'nginxError', 'phpFpm', 'worker:queue']),
    );
    for (const source of sources) expect(DeployLogSourceIdSchema.safeParse(source.id).success).toBe(true);
    const read = await core.deploy.logs.read({ ...dev, source: 'app' });
    expect(read.lines.every((line) => new TextEncoder().encode(line.text).length <= 4096)).toBe(true);
    await expect(core.deploy.logs.read({ ...dev, source: 'worker:emails' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    const { followId } = await core.deploy.logs.follow({ ...dev, source: 'app' });
    await core.deploy.logs.unfollow({ followId });
  });

  test('audits a Server read-only and keeps the last audit', async ({ core }) => {
    const { serverId } = await linked(core);
    expect(await core.deploy.audit.last({ serverId })).toBeNull();
    const audit = await core.deploy.audit.run({ serverId });
    expect(audit.serverId).toBe(serverId);
    expect(await core.deploy.audit.last({ serverId })).toEqual(audit);
    await expect(core.deploy.audit.run({ serverId: 'no-such-server' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('lists a Server’s backups, takes no credential, needs the engine, and runs or removes only a backup it has', async ({
    core,
  }) => {
    const { serverId } = await linked(core);
    expect(await core.deploy.backups.list({ serverId })).toEqual({ backups: [] });
    const install = {
      area: 'backup',
      action: 'install',
      slug: 'nightly',
      engine: 'mysql',
      database: 'app',
      schedule: 'daily at 03:30',
      keep: 7,
    } as const;
    // No field takes a credential: a dump logs in by the engine's own socket.
    await expect(
      core.deploy.changes.plan({ serverId, request: { ...install, password: 'hunter2' } as never }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    // This Server has no MySQL.
    await expect(core.deploy.changes.plan({ serverId, request: install })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'toolMissing' },
    });
    for (const request of [
      { area: 'backup', action: 'start', slug: 'nightly' },
      { area: 'backup', action: 'remove', slug: 'nightly', purge: false },
    ] as const)
      await expect(core.deploy.changes.plan({ serverId, request })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    await expect(core.deploy.backups.list({ serverId: 'no-such-server' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test(
    'restores only a dump a backup has, copies one only to a .gz path, and backs up a SQLite file only by its path (2.67.0)',
    async ({ core, target, chooseFiles }) => {
      const { serverId, dev } = await linked(core);
      const restore = {
        area: 'backup',
        action: 'restore',
        slug: 'nightly',
        dump: 'app-20261114-031500.sql.gz',
        beforeRestore: false,
        ...dev,
        olderAnyway: false,
      } as const;
      // A dump name is checked before anything reaches the Server.
      await expect(
        core.deploy.changes.plan({ serverId, request: { ...restore, dump: '../../etc/shadow' } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      await expect(core.deploy.changes.plan({ serverId, request: restore })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
      const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-download-'));
      dirs.push(dir);
      const file = path.join(dir, restore.dump);
      const download = { serverId, slug: 'nightly', dump: restore.dump, path: file };
      await expect(core.deploy.backups.download({ ...download, path: `${file}.sql` })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      // The core writes only the path the user picked in the save dialog.
      if (target === 'core')
        await expect(core.deploy.backups.download(download)).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([file], 'write');
      await expect(core.deploy.backups.download(download)).rejects.toMatchObject({
        code: 'NOT_FOUND',
        data: { reason: 'backupDumpMissing' },
      });
      expect(readdirSync(dir)).toEqual([]);
      const sqlite = {
        area: 'backup',
        action: 'install',
        slug: 'app',
        engine: 'sqlite',
        database: 'database',
        schedule: 'daily',
        keep: 7,
      } as const;
      await expect(core.deploy.changes.plan({ serverId, request: sqlite })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
      await expect(
        core.deploy.changes.plan({ serverId, request: { ...sqlite, path: '/etc/shadow.db' } }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    },
  );

  test('takes a heartbeat’s URL write-only, and plans its timer with the host it reaches but never the URL', async ({
    core,
  }) => {
    const { serverId } = await linked(core);
    await expect(
      core.deploy.changes.plan({
        serverId,
        request: { area: 'heartbeat', action: 'install', slug: 'app', every: 5 },
      }),
    ).rejects.toMatchObject({ data: { reason: 'heartbeatUrlMissing' } });
    const url = 'https://ping.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';
    expect(await core.deploy.heartbeats.setUrl({ serverId, slug: 'app', secret: url })).toBeNull();
    const { heartbeats } = await core.deploy.heartbeats.list({ serverId });
    expect(heartbeats).toEqual([
      { slug: 'app', host: 'ping.example.com', urlSet: true, every: null, after: null, installed: false },
    ]);
    const plan = await core.deploy.changes.plan({
      serverId,
      request: { area: 'heartbeat', action: 'install', slug: 'app', every: 5 },
    });
    expect(plan.serverReaches).toEqual(['ping.example.com:443']);
    expect(JSON.stringify(plan)).not.toContain('5b2f8c1e');
    // The hash binds the URL the plan was made with: a new one makes the plan stale.
    await core.deploy.heartbeats.setUrl({ serverId, slug: 'app', secret: `${url}-new` });
    await expect(
      core.deploy.changes.apply({ changeSetId: plan.changeSetId, hash: plan.hash }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
    await core.deploy.changes.discard({ changeSetId: plan.changeSetId });
    await expect(
      core.deploy.heartbeats.setUrl({ serverId, slug: 'app', secret: 'http://ping.example.com/x' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test('plans push-to-deploy for one approval, hands no private key back, writes the workflow it showed, and revokes', async ({
    core,
  }) => {
    const { dev } = await linked(core);
    const off = answerConfirms(core);
    try {
      const status = await core.deploy.ci.status(dev);
      expect(status).toMatchObject({ state: 'none', fingerprint: null });
      // The text the hash covers (2.41.0).
      expect(createHash('sha256').update(status.workflow.text, 'utf8').digest('hex')).toBe(
        status.workflow.hash,
      );
      await expect(
        core.deploy.ci.writeWorkflow({ ...dev, hash: status.workflow.hash }),
      ).rejects.toMatchObject({ data: { reason: 'ciNotInstalled' } });
      // A discarded plan can't be applied.
      const dropped = await core.deploy.ci.plan({ ...dev, action: 'install' });
      expect(await core.deploy.ci.discard({ planId: dropped.planId })).toBeNull();
      await expect(
        core.deploy.ci.apply({ planId: dropped.planId, hash: dropped.hash }),
      ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'missing' } });
      const plan = await core.deploy.ci.plan({ ...dev, action: 'install' });
      expect(SshCiKeyLineSchema.safeParse(plan.keyLine).success).toBe(true);
      expect(JSON.stringify(plan)).not.toMatch(/PRIVATE KEY/);
      const applied = await core.deploy.ci.apply({ planId: plan.planId, hash: plan.hash });
      expect(applied.fingerprint).toBe(plan.fingerprint);
      expect(JSON.stringify(applied)).not.toMatch(/PRIVATE KEY/);
      await expect(core.deploy.ci.writeWorkflow({ ...dev, hash: 'f'.repeat(64) })).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'mismatch' },
      });
      expect(await core.deploy.ci.writeWorkflow({ ...dev, hash: plan.workflow!.hash })).toEqual({
        path: plan.workflow?.path,
      });
      await expect(core.deploy.ci.plan({ ...dev, action: 'install' })).resolves.toMatchObject({
        action: 'install',
      });
      // Revoke takes the key line off the Server, for its own approval.
      const revoke = await core.deploy.ci.plan({ ...dev, action: 'revoke' });
      expect(revoke).toMatchObject({ keyLine: null, script: null, workflow: null, fingerprint: null });
      expect(await core.deploy.ci.apply({ planId: revoke.planId, hash: revoke.hash })).toMatchObject({
        fingerprint: null,
        copied: false,
      });
      expect(await core.deploy.ci.status(dev)).toMatchObject({ state: 'none', fingerprint: null });
      // Each applied plan is on the timeline with a public fingerprint, the revoked key's for revoke (2.41.0).
      const { events } = await core.timeline.list({ projectId: dev.projectId, filter: { kind: 'ciKey' } });
      expect(events.map((event) => DeployCiTimelineDataSchema.parse(event.data))).toEqual([
        { serverId: plan.serverId, action: 'revoke', fingerprint: plan.fingerprint },
        { serverId: plan.serverId, action: 'install', fingerprint: plan.fingerprint },
      ]);
      expect(JSON.stringify(events)).not.toMatch(/PRIVATE KEY|ssh-ed25519/);
    } finally {
      off();
    }
  });
});
