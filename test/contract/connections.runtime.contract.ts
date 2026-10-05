import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// connections.test/open/close/state (spec 02 §5.4). Owner: WP 1.6. Cases that need a live connection run on the
// core once the SQLite driver lands (WP 1.3) and are switched on at C1; until then packages/core/test/runtime covers
// them with FakeDriver.

const LIVE = { mockOnly: '1.3' };

async function sqliteId(core: CoreClient): Promise<string> {
  const { connections } = await core.connections.list();
  const sqlite = connections.find((c) => c.engine === 'sqlite');
  if (!sqlite) throw new Error('The fixture needs a SQLite connection');
  return sqlite.id;
}

contract('connections.runtime', ({ test }) => {
  test('answers NOT_FOUND for a connection that does not exist', async ({ core }) => {
    await expect(core.connections.open({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.state({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.close({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test(
    'opens a connection, broadcasting its states, and closes it',
    async ({ core }) => {
      const id = await sqliteId(core);
      expect(await core.connections.state({ id })).toEqual({ state: 'closed', error: null });
      const ready = new Promise<void>((resolve) =>
        core.on('connection.state', (e) => e.connectionId === id && e.state === 'ready' && resolve()),
      );
      const info = await core.connections.open({ id });
      await ready;
      expect(info).toMatchObject({ connectionId: id, engine: 'sqlite' });
      expect(await core.connections.state({ id })).toEqual({ state: 'ready', error: null });
      const closed = nextEvent(core, 'connection.state');
      await core.connections.close({ id });
      expect(await closed).toMatchObject({ connectionId: id, state: 'closed' });
    },
    LIVE,
  );

  test(
    'keeps a connection open while another window holds it',
    async ({ core, openWindow }) => {
      const id = await sqliteId(core);
      const other = openWindow('other');
      await core.connections.open({ id });
      await other.connections.open({ id });
      await core.connections.close({ id });
      expect(await other.connections.state({ id })).toMatchObject({ state: 'ready' });
      await other.connections.close({ id });
      expect(await other.connections.state({ id })).toMatchObject({ state: 'closed' });
    },
    LIVE,
  );

  test(
    'tests a draft and reports its steps',
    async ({ core }) => {
      const { connections } = await core.connections.list();
      const sqlite = connections.find((c) => c.engine === 'sqlite');
      if (!sqlite) throw new Error('The fixture needs a SQLite connection');
      const {
        id: _id,
        order: _order,
        storedSecrets: _s,
        createdAt: _c,
        updatedAt: _u,
        lastUsedAt: _l,
        ...draft
      } = sqlite;
      void [_id, _order, _s, _c, _u, _l];
      const result = await core.connections.test({ draft });
      expect(result.ok).toBe(true);
      expect(result.steps.map((s) => s.step)).toEqual(['tcp', 'tls', 'auth', 'ready']);
      expect(result.steps.find((s) => s.step === 'tls')?.status).toBe('skipped');
    },
    LIVE,
  );
});
