import { describe, expect, it } from 'vitest';

import { resolveServerApps } from '#core/servers/server-apps';
import type { OriginPort } from '#core/services';
import { serverDraft, useDeployCore } from './core';

// Monitor applet design §3 (WP 16.2): deploy says which apps a Server runs, through the server-apps seam: each linked
// environment's deploy path, live release, `.env` (for the mask on the Server) and the logs it has, and its history.

const start = useDeployCore();
const origin = { windowId: 'w1' } as unknown as OriginPort;

describe('deploy’s server apps', () => {
  it('lists the environments the Server serves, with their paths, their logs and their history', async () => {
    const t = start();
    const { projectId, serverId } = await t.project();
    for (const environmentKey of ['dev', 'staging'])
      await t.client.deploy.recipe.approve({ projectId, environmentKey });
    const { deployId } = await t.client.deploy.start({ projectId, environmentKey: 'dev' });
    await t.reach(deployId, 'succeeded');

    const apps = await resolveServerApps(t.core.services, serverId);

    // The recipe names no site and no PHP: the environment has no nginx or PHP-FPM log, only the app's.
    const appOf = (environmentKey: string, path: string) => ({
      projectId,
      environmentKey,
      path,
      livePath: `${path}/current`,
      envFile: `${path}/shared/.env`,
      logSources: [{ id: 'app', kind: 'app', path: `${path}/current/storage/logs/laravel.log`, root: false }],
    });
    expect(apps).toMatchObject([appOf('dev', '/var/www/app-dev'), appOf('staging', '/var/www/app-staging')]);
    const session = await t.server.open(serverId, origin, new AbortController().signal);
    expect((await apps[0]!.history(session)).map((entry) => entry.deployId)).toEqual([deployId]);
    expect(await apps[1]!.history(session)).toEqual([]);
  });

  it('knows no apps on a Server it doesn’t know, or one no environment links to', async () => {
    const t = start();
    await t.project();
    const { id: lone } = await t.client.servers.create({
      draft: serverDraft({ name: 'lone', host: 'lone.example.com' }),
    });

    expect(await resolveServerApps(t.core.services, 'srv_unknown')).toEqual([]);
    expect(await resolveServerApps(t.core.services, lone)).toEqual([]);
  });
});
