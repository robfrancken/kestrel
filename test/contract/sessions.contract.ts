import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract } from './_harness';

// sessions.* (spec 02 §5.9). Owner: WP 1.6. Live cases run on the core once the SQLite driver lands (WP 1.3) and are
// switched on at C1; packages/core/test/runtime covers them with FakeDriver meanwhile.

const LIVE = { mockOnly: '1.3' };

async function openSqlite(core: CoreClient): Promise<string> {
  const { connections } = await core.connections.list();
  const sqlite = connections.find((c) => c.engine === 'sqlite');
  if (!sqlite) throw new Error('The fixture needs a SQLite connection');
  await core.connections.open({ id: sqlite.id });
  return sqlite.id;
}

contract('sessions', ({ test }) => {
  test('never accepts an internal session key from a window', async ({ core }) => {
    for (const sessionKey of ['meta', 'job:1', 'cancel'])
      await expect(
        core.sessions.state({ connectionId: 'x', sessionKey: sessionKey as never }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test('answers NOT_FOUND for a connection that is not open', async ({ core }) => {
    await expect(
      core.sessions.state({ connectionId: 'no-such-connection', sessionKey: 'browse' }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test(
    'reports a session closed until configured, then open',
    async ({ core }) => {
      const connectionId = await openSqlite(core);
      expect(await core.sessions.state({ connectionId, sessionKey: 'tab:t1' })).toMatchObject({
        open: false,
        transaction: 'idle',
        busy: false,
      });
      const state = await core.sessions.configure({ connectionId, sessionKey: 'tab:t1' });
      expect(state).toMatchObject({ connectionId, sessionKey: 'tab:t1', open: true });
    },
    LIVE,
  );

  test(
    'closes a session and broadcasts its state',
    async ({ core }) => {
      const connectionId = await openSqlite(core);
      await core.sessions.configure({ connectionId, sessionKey: 'tab:t1' });
      const closed = new Promise((resolve) => core.on('session.state', (s) => !s.open && resolve(s)));
      await core.sessions.close({ connectionId, sessionKey: 'tab:t1', transaction: 'rollback' });
      expect(await closed).toMatchObject({ sessionKey: 'tab:t1', open: false });
      expect(await core.sessions.state({ connectionId, sessionKey: 'tab:t1' })).toMatchObject({
        open: false,
      });
    },
    LIVE,
  );
});
