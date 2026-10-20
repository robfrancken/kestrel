import { expect } from 'vitest';

import { contract } from './_harness';
import { openFixture, setSafeMode } from './_harness/live';

// activity.* (WP 4.1, frozen for WP 5.10). The core answers UNSUPPORTED until 5.10, so every case is mock-only. A
// kill runs under the `admin` safety origin.

contract('activity', ({ test }) => {
  test(
    'lists a blocked session with its blocker',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const sessions = await core.activity.list({ connectionId, includeIdle: true });
      const blocked = sessions.find((session) => session.blockedBy.length > 0);
      expect(blocked).toMatchObject({ state: 'waiting', own: false });
      expect(sessions.map((session) => session.id)).toContain(blocked?.blockedBy[0]);
      expect(sessions.some((session) => session.own)).toBe(true);
      const locks = await core.activity.locks({ connectionId });
      expect(locks.some((lock) => lock.processId === blocked?.id && !lock.granted)).toBe(true);
    },
    { mockOnly: '5.10' },
  );

  test(
    'kill on production needs confirmation',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const params = { connectionId, processId: '4101', mode: 'connection' as const };
      const asked = await core.activity.kill(params);
      expect(asked).toMatchObject({ status: 'needsConfirmation', environment: 'production' });
      if (asked.status !== 'needsConfirmation') return;
      await expect(core.activity.kill({ ...params, confirmationToken: asked.token })).resolves.toEqual({
        status: 'done',
      });
      const sessions = await core.activity.list({ connectionId, includeIdle: true });
      expect(sessions.map((session) => session.id)).not.toContain('4101');
      expect(sessions.find((session) => session.id === '4102')?.blockedBy).toEqual([]);
    },
    { mockOnly: '5.10' },
  );

  test(
    'kill on readOnly is rejected',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'readOnly');
      await expect(
        core.activity.kill({ connectionId, processId: '4101', mode: 'query' }),
      ).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    },
    { mockOnly: '5.10' },
  );
});
