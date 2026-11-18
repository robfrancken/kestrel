import { brand } from '@suite/brand';
import { DEPLOY_LOG_FOLLOWS_MAX, type DeployLogSource } from '@suite/contracts';
import { createCoreClient, createMemoryPair } from '@suite/rpc';
import { describe, expect, it } from 'vitest';

import { SECTION, useDeployCore, type DeployTestCore } from './core';

// Deploy Phase 4 plan §3.2 (DEPLOY-39) through the core, against the fake deploy server: an environment's log sources
// from its project file, a bounded read redacted again by the core, and follows that send their lines to the window
// that asked, at most four at once, gone when the core closes.

const start = useDeployCore();
const exe = brand.executableName;

const FILE = {
  deploy: {
    ...SECTION,
    recipe: { ...SECTION.recipe, php: '8.3' },
    environments: {
      ...SECTION.environments,
      dev: {
        path: '/var/www/app-dev',
        branch: 'main',
        site: { domains: ['dev.app.example.com'], tls: 'none' },
        workers: [{ name: 'queue', command: 'php artisan queue:work', processes: 1 }],
      },
    },
  },
};

async function linked(t: DeployTestCore, file: Record<string, unknown> = FILE) {
  const ids = await t.project(file);
  return { ...ids, dev: { projectId: ids.projectId, environmentKey: 'dev' } };
}

const until = async (check: () => boolean): Promise<void> => {
  for (let n = 0; n < 200 && !check(); n++) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

describe('deploy.logs', () => {
  it('lists the environment’s sources, each one the Server can read', async () => {
    const t = start();
    const { dev } = await linked(t);
    const { sources } = await t.client.deploy.logs.sources(dev);
    const slug = 'var-www-app-dev';
    expect(sources).toEqual<DeployLogSource[]>([
      {
        id: 'app',
        kind: 'app',
        path: '/var/www/app-dev/current/storage/logs/laravel.log',
        available: true,
        reason: null,
      },
      {
        id: 'nginxAccess',
        kind: 'nginxAccess',
        path: `/var/log/nginx/${exe}-${slug}.access.log`,
        available: true,
        reason: null,
      },
      {
        id: 'nginxError',
        kind: 'nginxError',
        path: `/var/log/nginx/${exe}-${slug}.error.log`,
        available: true,
        reason: null,
      },
      { id: 'phpFpm', kind: 'phpFpm', path: '/var/log/php8.3-fpm.log', available: true, reason: null },
      {
        id: 'worker:queue',
        kind: 'worker',
        path: `/var/log/${exe}/${slug}/queue.log`,
        available: true,
        reason: null,
      },
    ]);
  });

  it('reads a source bounded, redacting what the Server’s mask let through', async () => {
    const t = start();
    const { dev, serverId } = await linked(t);
    t.server.folder(serverId, '/var/www/app-dev').appLog =
      '[2026-10-28 09:00:00] production.ERROR: login failed password=hunter2hunter2\n' +
      '[2026-10-28 09:00:01] production.INFO: ok\n';
    const read = await t.client.deploy.logs.read({ ...dev, source: 'app' });
    expect(read).toEqual({
      lines: [
        {
          text: '[2026-10-28 09:00:00] production.ERROR: login failed password=[redacted]',
          cut: false,
          at: '2026-10-28T09:00:00.000Z',
        },
        { text: '[2026-10-28 09:00:01] production.INFO: ok', cut: false, at: '2026-10-28T09:00:01.000Z' },
      ],
      from: 0,
      atStart: true,
    });
    const nginx = await t.client.deploy.logs.read({ ...dev, source: 'nginxAccess' });
    expect(nginx.lines.length).toBeGreaterThan(0);
  });

  it('refuses a source the environment doesn’t have, and one it can’t read', async () => {
    const t = start();
    const { dev } = await linked(t, {
      deploy: { ...FILE.deploy, recipe: { ...SECTION.recipe, php: undefined } },
    });
    await expect(t.client.deploy.logs.read({ ...dev, source: 'worker:emails' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(t.client.deploy.logs.read({ ...dev, source: 'phpFpm' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'sourceUnavailable' },
    });
    await expect(t.client.deploy.logs.follow({ ...dev, source: 'phpFpm' })).rejects.toMatchObject({
      data: { reason: 'sourceUnavailable' },
    });
  });

  it('follows a source to this window, at most four at once, and stops on unfollow and when the core closes', async () => {
    const t = start();
    const { dev, serverId } = await linked(t);
    const lines: Array<{ followId: string; text: string[] }> = [];
    t.client.on('deploy.logs.lines', (event) =>
      lines.push({ followId: event.followId, text: event.lines.map((line) => line.text) }),
    );
    const { followId } = await t.client.deploy.logs.follow({ ...dev, source: 'app' });
    await until(() => lines.some((event) => event.followId === followId));
    expect(lines[0]?.text).toEqual(['production.INFO: followed']);
    expect(t.server.following(serverId)).toBe(1);

    await t.client.deploy.logs.unfollow({ followId });
    await until(() => t.server.following(serverId) === 0);
    // Unfollowing again, or a follow that already ended, changes nothing.
    await t.client.deploy.logs.unfollow({ followId });

    const sources = ['app', 'nginxAccess', 'nginxError', 'phpFpm'] as const;
    for (const source of sources.slice(0, DEPLOY_LOG_FOLLOWS_MAX))
      await t.client.deploy.logs.follow({ ...dev, source });
    await expect(t.client.deploy.logs.follow({ ...dev, source: 'worker:queue' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'followLimit' },
    });
    await until(() => t.server.following(serverId) === DEPLOY_LOG_FOLLOWS_MAX);
    // A restart closes this core first.
    t.restart();
    await until(() => t.server.following(serverId) === 0);
  });

  it('stops a follow whose window went while it started (#405’s review, item 6)', async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let held = false;
    let spawned = false;
    const t = start({
      holdFollow: () => {
        held = true;
        return gate.then(() => {
          spawned = true;
        });
      },
    });
    const { dev, serverId } = await linked(t);
    const [transport, port] = createMemoryPair();
    t.core.connect(port);
    const window = createCoreClient(transport, { windowId: 'w2', validateResults: true });
    const asked = window.deploy.logs.follow({ ...dev, source: 'app' }).catch((error: unknown) => error);
    await until(() => held);
    transport.close();
    await asked;
    open();
    await until(() => spawned);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(t.server.following(serverId)).toBe(0);
  });
});
