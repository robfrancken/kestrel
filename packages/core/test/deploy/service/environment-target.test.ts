import { describe, expect, it } from 'vitest';

import { resolveEnvironmentTarget } from '#core/servers/environment-targets';
import type { OriginPort } from '#core/services';
import { SECTION, useDeployCore } from './core';

// Sites Phase 3 plan §3.5: deploy says where an environment's `.env` lives (its migrate Server, `<path>/shared/.env`
// for releases) and reads its keys with its own reader, names only, for `sites`' parity.

const start = useDeployCore();
const origin = { windowId: 'w1' } as unknown as OriginPort;

describe('deploy’s environment target', () => {
  it('names the migrate Server and the recipe’s PHP, and reads <path>/shared/.env names only', async () => {
    const t = start();
    const { projectId, serverId } = await t.project({
      deploy: { ...SECTION, recipe: { ...SECTION.recipe, php: '8.3' } },
    });
    const staging = { projectId, environmentKey: 'staging' };
    t.answer(true);
    await t.client.deploy.env.set({ ...staging, changes: [{ name: 'APP_KEY', secret: 'sk_live_DISTINCT' }] });

    const target = await resolveEnvironmentTarget(t.core.services, staging);

    expect(target).toMatchObject({ serverId, php: '8.3' });
    const keys = await target!.envKeys(await t.server.open(serverId, origin, new AbortController().signal));
    expect(keys).toEqual({
      file: '/var/www/app-staging/shared/.env',
      exists: true,
      keys: [{ name: 'APP_KEY', empty: false }],
      truncated: false,
    });
    expect(JSON.stringify(keys)).not.toContain('sk_live_DISTINCT');
  });

  it('knows no environment without deploy settings or a linked Server', async () => {
    const t = start();
    const { projectId } = await t.project();

    expect(
      await resolveEnvironmentTarget(t.core.services, { projectId, environmentKey: 'local' }),
    ).toBeNull();
    expect(
      await resolveEnvironmentTarget(t.core.services, { projectId, environmentKey: 'production' }),
    ).toBeNull();
  });
});
