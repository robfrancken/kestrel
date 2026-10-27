import { describe, expect, it } from 'vitest';

import {
  registerEnvironmentTargets,
  resolveEnvironmentTarget,
  type EnvironmentTarget,
} from '#core/servers/environment-targets';
import type { CoreServices } from '#core/services';

// Sites Phase 3 plan §3.5: where an environment's `.env` lives on its server is deploy's knowledge. deploy registers
// a resolver, and `sites` asks here without importing deploy. No core starts in this file, so nothing else registered.

const core = {} as CoreServices;
const query = { projectId: 'p1', environmentKey: 'production' };
const target = (serverId: string): EnvironmentTarget => ({
  serverId,
  php: '8.3',
  envKeys: () =>
    Promise.resolve({ file: '/var/www/app/shared/.env', exists: true, keys: [], truncated: false }),
});

describe('environment targets', () => {
  it('answers null with no resolver', async () => {
    expect(await resolveEnvironmentTarget(core, query)).toBeNull();
  });

  it('answers the first resolver that knows the environment, and none once it unregisters', async () => {
    const asked: unknown[] = [];
    const none = registerEnvironmentTargets((services, q) => {
      asked.push([services, q]);
      return Promise.resolve(null);
    });
    const web = registerEnvironmentTargets(() => Promise.resolve(target('web-1')));

    expect((await resolveEnvironmentTarget(core, query))?.serverId).toBe('web-1');
    expect(asked).toEqual([[core, query]]);

    web();
    none();
    expect(await resolveEnvironmentTarget(core, query)).toBeNull();
  });
});
