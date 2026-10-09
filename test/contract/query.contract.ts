import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// query.* (spec 02 §5.10). Owner: WP 1.6. Running a query needs a live connection, which the core gets from the
// SQLite driver (WP 1.3); those cases are switched on at C1. packages/core/test/query covers them with FakeDriver.

const LIVE = { mockOnly: '1.3' };

async function openSqlite(core: CoreClient): Promise<string> {
  const { connections } = await core.connections.list();
  const sqlite = connections.find((c) => c.engine === 'sqlite');
  if (!sqlite) throw new Error('The fixture needs a SQLite connection');
  await core.connections.open({ id: sqlite.id });
  return sqlite.id;
}

contract('query', ({ test }) => {
  test('answers NOT_FOUND for a connection that is not open', async ({ core }) => {
    await expect(
      core.query.run({
        connectionId: 'no-such-connection',
        sessionKey: 'tab:t1',
        sql: 'SELECT 1',
        sqlOffset: 0,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  test('cancelling an unknown run is a no-op', async ({ core }) => {
    await expect(core.query.cancel({ runId: 'no-such-run' })).resolves.toBeFalsy();
  });

  test('never accepts an internal session key from a window', async ({ core }) => {
    await expect(
      core.query.run({ connectionId: 'x', sessionKey: 'meta' as never, sql: 'SELECT 1', sqlOffset: 0 }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test(
    'starts a run and reports each statement, then the run',
    async ({ core }) => {
      const connectionId = await openSqlite(core);
      const statementFinished = nextEvent(core, 'query.statementFinished');
      const runFinished = nextEvent(core, 'query.runFinished');
      const started = await core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: 'SELECT 1 AS a',
        sqlOffset: 0,
      });
      expect(started).toMatchObject({
        status: 'started',
        statements: [{ index: 0, sql: 'SELECT 1 AS a', start: 0, end: 13, classification: { kind: 'read' } }],
      });
      if (started.status !== 'started') return;
      expect(await statementFinished).toMatchObject({ runId: started.runId, index: 0, status: 'ok' });
      expect(await runFinished).toMatchObject({ runId: started.runId, status: 'ok' });
    },
    LIVE,
  );
});
