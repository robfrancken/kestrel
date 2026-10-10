import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { openSqlite } from './_harness/live';

// query.* (spec 02 §5.10). Owner: WP 1.6. Live cases run on a SQLite connection on both targets.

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

  test('starts a run and reports each statement, then the run', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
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
  });
});
