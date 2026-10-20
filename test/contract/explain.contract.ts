import { expect } from 'vitest';

import { contract } from './_harness';
import { openFixture, setSafeMode } from './_harness/live';

// explain.* (WP 4.1, frozen for WP 5.9 Visual EXPLAIN). The core answers UNSUPPORTED until 5.9, so every case is
// mock-only. Query lens amendment 3: without `analyze` nothing runs and the gate isn't asked.

const ORDERS = { database: 'shop', schema: 'public', name: 'orders', kind: 'table' } as const;

contract('explain', ({ test }) => {
  test(
    'plans without running: analyze absent leaves rows unchanged',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const count = () =>
        core.table.count({ ref: { connectionId, ...ORDERS }, filters: null, mode: 'exact' });
      const before = await count();
      const result = await core.explain.plan({
        connectionId,
        sessionKey: 'tab:t1',
        sql: 'DELETE FROM orders',
      });
      expect(result).toMatchObject({ status: 'done', plan: { analyzed: false, highlights: [] } });
      if (result.status !== 'done') return;
      expect(result.plan.root.children[0]?.relation?.name).toBe('orders');
      expect(await count()).toEqual(before);
    },
    { mockOnly: '5.9' },
  );

  test(
    'ANALYZE of a write asks for confirmation',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      const params = {
        connectionId,
        sessionKey: 'tab:t1' as const,
        sql: 'DELETE FROM orders WHERE id = 1',
        analyze: true,
      };
      const asked = await core.explain.plan(params);
      expect(asked).toMatchObject({ status: 'needsConfirmation', environment: 'production' });
      if (asked.status !== 'needsConfirmation') return;
      await expect(core.explain.plan({ ...params, confirmationToken: asked.token })).resolves.toMatchObject({
        status: 'done',
        plan: { analyzed: true },
      });
    },
    { mockOnly: '5.9' },
  );

  test(
    'ANALYZE of a write is rejected on readOnly',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await setSafeMode(core, connectionId, 'readOnly');
      const params = { connectionId, sessionKey: 'tab:t1' as const, sql: 'DELETE FROM orders WHERE id = 1' };
      await expect(core.explain.plan({ ...params, analyze: true })).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
      await expect(core.explain.plan(params)).resolves.toMatchObject({ status: 'done' });
    },
    { mockOnly: '5.9' },
  );
  test(
    'refuses more than one statement',
    async ({ core }) => {
      const connectionId = await openFixture(core, 'prod-eu');
      await expect(
        core.explain.plan({ connectionId, sessionKey: 'tab:t1', sql: 'SELECT 1; DELETE FROM orders' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'oneStatement' } });
      await expect(core.explain.running({ connectionId, processId: '4102' })).resolves.toMatchObject({
        plan: { analyzed: false },
      });
    },
    { mockOnly: '5.9' },
  );
});
