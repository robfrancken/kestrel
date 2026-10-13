import type { ServerDraft } from '@suite/contracts';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// servers.* (suite integration design §4.2). Owner: I3 writes these against the mock; I2 removes `mockOnly`.
// servers.test needs a real SSH host on the core, so it is covered by the mock's unit tests and I2's integration tests.

const draft: ServerDraft = {
  name: 'contract-web',
  host: 'web.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
};

contract('servers', ({ test }) => {
  test(
    'creates, gets, lists, updates and removes a Server',
    async ({ core }) => {
      const server = await core.servers.create({ draft });
      expect(server).toEqual({ ...draft, id: expect.any(String) as string });
      expect(await core.servers.get({ id: server.id })).toEqual(server);
      expect((await core.servers.list()).map((s) => s.id)).toContain(server.id);
      const updated = await core.servers.update({ id: server.id, draft: { ...draft, port: 2222 } });
      expect(updated).toEqual({ ...server, port: 2222 });
      await core.servers.remove({ id: server.id });
      await expect(core.servers.get({ id: server.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { mockOnly: '7.2' },
  );

  test(
    'broadcasts servers.changed to every window',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      const created = nextEvent(other, 'servers.changed');
      const server = await core.servers.create({ draft });
      expect(await created).toEqual({ serverId: server.id, reason: 'created' });
      const updated = nextEvent(other, 'servers.changed');
      await core.servers.update({ id: server.id, draft: { ...draft, name: 'renamed' } });
      expect(await updated).toEqual({ serverId: server.id, reason: 'updated' });
      const removed = nextEvent(other, 'servers.changed');
      await core.servers.remove({ id: server.id });
      expect(await removed).toEqual({ serverId: server.id, reason: 'removed' });
    },
    { mockOnly: '7.2' },
  );

  test(
    'answers NOT_FOUND for an unknown Server',
    async ({ core }) => {
      await expect(core.servers.get({ id: 'no-such-server' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(core.servers.remove({ id: 'no-such-server' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '7.2' },
  );
});
