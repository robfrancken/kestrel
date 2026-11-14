import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract } from './_harness';
import { openFixture, openSqlite, setSafeMode } from './_harness/live';

// activity.* (WP 4.1, WP 5.10). The core target has only SQLite, which has no server sessions: both targets answer
// UNSUPPORTED there. The cases on the mock's Postgres and MySQL fixtures stay mock-only; the core's integration tests
// cover those servers (as diff.contract.ts does). A kill names only a session the connection listed, never one of its
// own; it is the dialect's statement, gated under the `admin` safety origin, and ending a session is destructive.

/** Lists `prod-eu`'s sessions, so a kill may name them. */
async function listed(core: CoreClient): Promise<string> {
  const connectionId = await openFixture(core, 'prod-eu');
  await core.activity.list({ connectionId, includeIdle: true });
  return connectionId;
}

contract('activity', ({ test }) => {
  test('SQLite has no server sessions: every method answers UNSUPPORTED', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
    for (const call of [
      () => core.activity.list({ connectionId }),
      () => core.activity.locks({ connectionId }),
      () => core.activity.status({ connectionId }),
      () => core.activity.variables({ connectionId, kind: 'variables' }),
      () => core.activity.kill({ connectionId, processId: '1', mode: 'query' }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  test(
    'lists a blocked session with its blocker',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const { items: sessions, truncated } = await core.activity.list({ connectionId, includeIdle: true });
      expect(truncated).toBe(false);
      const blocked = sessions.find((session) => session.blockedBy.length > 0);
      expect(blocked).toMatchObject({ state: 'waiting', own: false, queryTruncated: false });
      expect(sessions.map((session) => session.id)).toContain(blocked?.blockedBy[0]);
      expect(sessions.some((session) => session.own)).toBe(true);
      const locks = await core.activity.locks({ connectionId });
      expect(locks.items.some((lock) => lock.processId === blocked?.id && !lock.granted)).toBe(true);
    },
    { mockOnly: '5.10' },
  );

  test(
    'status names the privilege that limits the session list',
    async ({ core }) => {
      const limited = await openFixture(core, 'staging-shop');
      expect(await core.activity.status({ connectionId: limited })).toMatchObject({ limitedBy: 'PROCESS' });
      const { items } = await core.activity.list({ connectionId: limited, includeIdle: true });
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((session) => session.user === 'shop_app')).toBe(true);
      const full = await openFixture(core, 'prod-eu');
      expect(await core.activity.status({ connectionId: full })).toMatchObject({ limitedBy: null });
    },
    { mockOnly: '5.10' },
  );

  test(
    'kill on production needs confirmation, naming the session it ends',
    async ({ core }) => {
      const connectionId = await listed(core);
      const params = { connectionId, processId: '4101', mode: 'connection' as const };
      const asked = await core.activity.kill(params);
      expect(asked).toMatchObject({
        status: 'needsConfirmation',
        environment: 'production',
        process: { id: '4101', user: 'shop_app', database: 'shop' },
      });
      if (asked.status !== 'needsConfirmation') return;
      expect(asked.process?.query).toContain('UPDATE orders');
      await expect(core.activity.kill({ ...params, confirmationToken: asked.token })).resolves.toEqual({
        status: 'done',
      });
      const { items: sessions } = await core.activity.list({ connectionId, includeIdle: true });
      expect(sessions.map((session) => session.id)).not.toContain('4101');
      expect(sessions.find((session) => session.id === '4102')?.blockedBy).toEqual([]);
    },
    { mockOnly: '5.10' },
  );

  test(
    'kill on readOnly is rejected',
    async ({ core }) => {
      const connectionId = await listed(core);
      await setSafeMode(core, connectionId, 'readOnly');
      await expect(
        core.activity.kill({ connectionId, processId: '4101', mode: 'query' }),
      ).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    },
    { mockOnly: '5.10' },
  );

  test(
    'a kill without the privilege names it',
    async ({ core }) => {
      const connectionId = await listed(core);
      await setSafeMode(core, connectionId, 'off');
      await expect(
        core.activity.kill({ connectionId, processId: '17', mode: 'connection' }),
      ).rejects.toMatchObject({
        code: 'QUERY_ERROR',
        data: { reason: 'missingPrivilege', privilege: 'superuser' },
      });
    },
    { mockOnly: '5.10' },
  );

  test(
    'refuses a session the connection never listed',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'off');
      await expect(
        core.activity.kill({ connectionId, processId: '4101', mode: 'query' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notListed' } });
    },
    { mockOnly: '5.10' },
  );

  test(
    "refuses one of the connection's own sessions",
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'off');
      const { items } = await core.activity.list({ connectionId, includeIdle: true });
      const own = items.find((session) => session.own);
      if (!own) throw new Error('The connection lists its own sessions');
      await expect(
        core.activity.kill({ connectionId, processId: own.id, mode: 'connection' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'ownSession' } });
    },
    { mockOnly: '5.10' },
  );

  test(
    'a session ended since the list is gone',
    async ({ core }) => {
      const connectionId = await listed(core);
      await setSafeMode(core, connectionId, 'off');
      await expect(
        core.activity.kill({ connectionId, processId: '4101', mode: 'connection' }),
      ).resolves.toEqual({ status: 'done' });
      await expect(
        core.activity.kill({ connectionId, processId: '4101', mode: 'query' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'processGone' } });
    },
    { mockOnly: '5.10' },
  );

  test(
    'on production, ending a session asks for the typed name; cancelling a query does not',
    async ({ core }) => {
      const connectionId = await listed(core);
      const ending = await core.activity.kill({ connectionId, processId: '4101', mode: 'connection' });
      expect(ending).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
      if (ending.status === 'needsConfirmation')
        expect(ending.statements[0]?.classification).toMatchObject({
          destructive: true,
          reasons: ['dataLoss'],
        });
      expect(await core.activity.kill({ connectionId, processId: '4101', mode: 'query' })).toMatchObject({
        status: 'needsConfirmation',
        requireTypedName: false,
      });
    },
    { mockOnly: '5.10' },
  );
});
