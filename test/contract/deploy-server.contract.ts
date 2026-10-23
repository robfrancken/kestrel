import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { ServerChangeTimelineDataSchema, type ServerJob, type ServerJobState } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, beforeAll, expect } from 'vitest';

import { createTestDeployServer, useTestDeployBackend } from '../../packages/core/test/deploy/test-server';
import { chosenFolder, contract } from './_harness';

// deploy.servers.*, deploy.changes.* and deploy.jobs.* (deploy Phase 2 plan §3.1–§3.5, §5.6): the Server page. Frozen
// by deploy Phase 2's contract PR (2.29.0). The probe (15.11a, PR 8) and the change-set engine's wiring (15.11b, PR
// 9), sites and PHP (15.12a, PR 10), and services, workers and cron (15.13, PR 12) run on both targets; each other
// case runs on the mock only until the Phase 2 PR that builds it in the core: 15.14 (the firewall, PR 13), and 15.16b
// (PR 17) for a change-set job on the core's fake Server, which runs none yet. Each case links one Server to a
// Project's dev environment (`allow`: change sets apply without asking), whose recipe has a site, a worker and the
// scheduler. The core reaches the fake deploy server (packages/core/test/deploy) in place of SSH, as in
// deploy.contract.ts.

const dirs: string[] = [];
beforeAll(() => {
  useTestDeployBackend(createTestDeployServer());
});
afterAll(() => {
  useTestDeployBackend(null);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Project whose dev environment is linked to web-1, with a site, a worker and the scheduler, its recipe approved. */
async function linked(core: CoreClient) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-deploy-server-'));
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

/** Answers every confirm prompt this window gets (provision asks even in development); returns the unsubscribe. */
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

async function finished(
  core: CoreClient,
  jobId: string,
  state: ServerJobState = 'succeeded',
): Promise<ServerJob> {
  const started = Date.now();
  for (;;) {
    const job = await core.deploy.jobs.get({ jobId });
    if (job.state === state) return job;
    if (Date.now() - started > 5000) throw new Error(`Job ${jobId} is ${job.state}, not ${state}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

contract('deploy-server', ({ test }) => {
  test('probes a Server read-only', async ({ core }) => {
    const { serverId } = await linked(core);
    const probe = await core.deploy.servers.probe({ serverId });
    expect(probe).toMatchObject({ supported: true, privilege: 'sudo', home: '/home/deploy' });
    expect(probe.load).toHaveLength(3);
    await expect(core.deploy.servers.probe({ serverId: 'no-such-server' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('lists what the Server manages, and what a linked environment expects as missing', async ({
    core,
  }) => {
    const { dev, serverId } = await linked(core);
    const state = await core.deploy.servers.state({ serverId });
    expect(state.environments).toMatchObject([dev]);
    expect(state.files.map((f) => [f.area, f.drift]).sort()).toEqual([
      ['cron', 'missing'],
      ['site', 'missing'],
      ['site', 'missing'],
      ['workers', 'missing'],
    ]);
    expect(state.sites).toEqual([]);
  });

  test('names the linked environments, and keeps live only a hand-edited managed file', async ({ core }) => {
    const { dev, serverId } = await linked(core);
    expect((await core.deploy.servers.state({ serverId })).environments).toMatchObject([dev]);
    await expect(
      core.deploy.changes.plan({
        serverId,
        request: { area: 'keepLive', path: `/etc/cron.d/${brand.executableName}-var-www-app-dev` },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notManaged' } });
  });

  test('plans a site from the project file, and applies only the hash shown', async ({ core }) => {
    const { dev, serverId } = await linked(core);
    const changes = await core.deploy.changes.plan({
      serverId,
      request: { area: 'site', ...dev, action: 'apply' },
    });
    expect(changes).toMatchObject({ riskClass: 'write', context: dev, rung: { rung: 'allow' } });
    const files = changes.operations.flatMap((op) => (op.kind === 'file' ? [op] : []));
    expect(files.map((f) => [f.before, f.drift, f.owner, f.mode])).toEqual([
      [null, 'missing', 'root', '0644'],
      [null, 'missing', 'root', '0644'],
    ]);
    expect(files.every((f) => f.after?.split('\n')[0]?.includes('-managed v1 sha256:'))).toBe(true);
    await expect(
      core.deploy.changes.apply({ changeSetId: changes.changeSetId, hash: 'e'.repeat(64) }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
  });

  test(
    // The core's fake Server runs no change-set job yet: the job, the state and the timeline run on the mock only.
    'applies a site change set and records the job',
    async ({ core }) => {
      const { dev, serverId } = await linked(core);
      const changes = await core.deploy.changes.plan({
        serverId,
        request: { area: 'site', ...dev, action: 'apply' },
      });
      const { jobId } = await core.deploy.changes.apply({
        changeSetId: changes.changeSetId,
        hash: changes.hash,
      });
      const job = await finished(core, jobId);
      expect(job).toMatchObject({ area: 'site', action: 'apply', ...dev, reverted: false });
      const state = await core.deploy.servers.state({ serverId });
      expect(state.files.filter((f) => f.area === 'site').map((f) => f.drift)).toEqual(['none', 'none']);
      expect(state.sites).toMatchObject([{ domains: ['dev.app.example.com'], tls: false, environment: dev }]);
      expect((await core.deploy.jobs.list({ serverId })).jobs.map((j) => j.jobId)).toEqual([jobId]);
      const { events } = await core.timeline.list({
        projectId: dev.projectId,
        filter: { kind: 'serverChange' },
      });
      expect(ServerChangeTimelineDataSchema.parse(events[0]?.data)).toMatchObject({
        jobId,
        outcome: 'succeeded',
      });
    },
    { mockOnly: '15.16b' },
  );

  test('discards a change set, which then can’t be applied; a Server-level change uses the Server’s tag', async ({
    core,
  }) => {
    const { serverId } = await linked(core);
    const changes = await core.deploy.changes.plan({
      serverId,
      request: { area: 'php', version: '8.3', action: 'cliDefault' },
    });
    expect(changes.context).toEqual({ tag: 'development', name: 'web-1' });
    await core.deploy.changes.discard({ changeSetId: changes.changeSetId });
    await expect(
      core.deploy.changes.apply({ changeSetId: changes.changeSetId, hash: changes.hash }),
    ).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
  });

  test('plans installing a service from the archive', async ({ core }) => {
    const { serverId } = await linked(core);
    const changes = await core.deploy.changes.plan({
      serverId,
      request: { area: 'service', service: 'redis', action: 'install' },
    });
    expect(changes).toMatchObject({ riskClass: 'provision', warnings: ['packagesStay'] });
    expect(changes.operations).toContainEqual({
      kind: 'packages',
      install: ['redis-server'],
      remove: [],
      sources: [],
    });
  });

  test(
    // The core's fake Server runs no change-set job yet: the job and its cancel run on the mock only.
    'installs a service from the archive, and cancels a job',
    async ({ core }) => {
      const { serverId } = await linked(core);
      const changes = await core.deploy.changes.plan({
        serverId,
        request: { area: 'service', service: 'redis', action: 'install' },
      });
      const off = answerConfirms(core);
      const { jobId } = await core.deploy.changes.apply({
        changeSetId: changes.changeSetId,
        hash: changes.hash,
      });
      off();
      await core.deploy.jobs.cancel({ jobId });
      expect((await core.deploy.jobs.get({ jobId })).state).toBe('cancelled');
      await expect(core.deploy.jobs.cancel({ jobId })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'alreadyFinished' },
      });
    },
    { mockOnly: '15.16b' },
  );

  test(
    'refuses a firewall rule set that would drop this machine’s SSH session',
    async ({ core }) => {
      const { serverId } = await linked(core);
      const http = {
        action: 'allow',
        port: 80,
        toPort: null,
        proto: 'tcp',
        from: 'any',
        comment: 'http',
      } as const;
      const refused: unknown = await core.deploy.changes
        .plan({ serverId, request: { area: 'firewall', action: 'apply', rules: [http] } })
        .catch((error: unknown) => error);
      expect(refused).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'firewallLockout', port: 22 } });
      const changes = await core.deploy.changes.plan({
        serverId,
        request: { area: 'firewall', action: 'apply', rules: [{ ...http, port: 22, comment: 'ssh' }, http] },
      });
      expect(changes.riskClass).toBe('provision');
      const off = answerConfirms(core);
      const { jobId } = await core.deploy.changes.apply({
        changeSetId: changes.changeSetId,
        hash: changes.hash,
      });
      off();
      const job = await finished(core, jobId);
      expect(job.steps.map((s) => s.id)).toContain('guard');
    },
    { mockOnly: '15.14' },
  );
});
