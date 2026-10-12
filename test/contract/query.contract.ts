import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { openSqlite, withItems } from './_harness/live';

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

  test('marks a single-table select with its key editable (WP 3.1)', async ({ core, target }) => {
    const { connectionId, ref } = await withItems(core, target);
    const opened = nextEvent(core, 'query.resultOpened');
    const runFinished = nextEvent(core, 'query.runFinished');
    await core.query.run({
      connectionId,
      sessionKey: 'tab:contract',
      sql: 'SELECT id, label FROM contract_items',
      sqlOffset: 0,
    });
    const { result } = await opened;
    expect(result).toMatchObject({ editable: { table: ref, keyColumns: ['id'] }, notEditableReason: null });
    await runFinished;
    expect(await core.results.info({ resultId: result.resultId })).toMatchObject({
      editable: { keyColumns: ['id'] },
      notEditableReason: null,
    });
  });

  test('does not mark an expression-only select editable, and says why (WP 3.1)', async ({
    core,
    target,
  }) => {
    const connectionId = await openSqlite(core, target);
    const opened = nextEvent(core, 'query.resultOpened');
    const runFinished = nextEvent(core, 'query.runFinished');
    await core.query.run({ connectionId, sessionKey: 'tab:contract', sql: 'SELECT 1 AS a', sqlOffset: 0 });
    expect((await opened).result).toMatchObject({ editable: null, notEditableReason: 'unknownSource' });
    await runFinished;
  });
});
