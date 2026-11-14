import type { ServerChangeSet } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { registerServerChanges, serverChanges, type ServerChangeProvider } from '#core/servers/changes';
import type { CoreServices, OriginPort } from '#core/services';

// Monitor applet design §4.9: the monitor's changes are deploy's change sets, reached through this seam. No core starts
// in this file, so nothing else registered.

const core = {} as CoreServices;
const origin: OriginPort = { id: 'w1', windowId: 1 };

describe('the server-changes seam', () => {
  it('is UNSUPPORTED until an engine registers, and asks the one registered for this core', async () => {
    expect(() => serverChanges(core)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    const asked: unknown[] = [];
    const provider: ServerChangeProvider = {
      plan: (serverId, request) => {
        asked.push([serverId, request]);
        return Promise.resolve({ changeSetId: 'c1' } as ServerChangeSet);
      },
      apply: () => Promise.resolve({ jobId: 'j1' }),
    };
    const off = registerServerChanges((services) => {
      expect(services).toBe(core);
      return provider;
    });
    const set = await serverChanges(core).plan('srv1', { area: 'monitorWatcher', action: 'remove' }, origin);
    expect(set.changeSetId).toBe('c1');
    expect(asked).toEqual([['srv1', { area: 'monitorWatcher', action: 'remove' }]]);
    expect(await serverChanges(core).apply('c1', 'h', origin)).toEqual({ jobId: 'j1' });
    off();
    expect(() => serverChanges(core)).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });
});
