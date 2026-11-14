import { describe, expect, it } from 'vitest';

import { registerServerApps, resolveServerApps, type ServerApp } from '#core/servers/server-apps';
import type { CoreServices } from '#core/services';

// Monitor applet design §3: which apps a Server runs is deploy's knowledge. deploy registers a resolver, and another
// applet asks here without importing deploy. No core starts in this file, so nothing else registered.

const core = {} as CoreServices;
const app = (environmentKey: string): ServerApp => ({
  projectId: 'p1',
  environmentKey,
  path: `/var/www/${environmentKey}`,
  livePath: `/var/www/${environmentKey}/current`,
  envFile: `/var/www/${environmentKey}/shared/.env`,
  logSources: [],
  history: () => Promise.resolve([]),
});

describe('server apps', () => {
  it('answers none with no resolver', async () => {
    expect(await resolveServerApps(core, 'srv_1')).toEqual([]);
  });

  it('answers every resolver’s apps in the order they registered, and none once they unregister', async () => {
    const asked: unknown[] = [];
    const first = registerServerApps((services, serverId) => {
      asked.push([services, serverId]);
      return Promise.resolve([app('staging')]);
    });
    const second = registerServerApps(() => Promise.resolve([app('production')]));

    expect((await resolveServerApps(core, 'srv_1')).map((a) => a.environmentKey)).toEqual([
      'staging',
      'production',
    ]);
    expect(asked).toEqual([[core, 'srv_1']]);

    first();
    second();
    expect(await resolveServerApps(core, 'srv_1')).toEqual([]);
  });
});
