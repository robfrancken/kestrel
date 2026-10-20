import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { openSqlite, setSafeMode, withItems } from './_harness/live';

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

  test('refuses SQLite ATTACH and VACUUM INTO even at level off, runs nothing, and still runs VACUUM', async ({
    core,
    target,
  }) => {
    const connectionId = await openSqlite(core, target);
    await setSafeMode(core, connectionId, 'off');
    // Real paths: on the core, a statement that ran would leave its file here.
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-attach-'));
    try {
      for (const sql of [
        `ATTACH '${path.join(dir, 'attached.db')}' AS y`,
        `VACUUM INTO '${path.join(dir, 'copy.db')}'`,
      ])
        await expect(
          core.query.run({ connectionId, sessionKey: 'tab:contract', sql, sqlOffset: 0 }),
        ).rejects.toMatchObject({
          code: 'UNSUPPORTED',
          message:
            "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
        });
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const runFinished = nextEvent(core, 'query.runFinished');
    const started = await core.query.run({
      connectionId,
      sessionKey: 'tab:contract',
      sql: 'VACUUM',
      sqlOffset: 0,
    });
    expect(started).toMatchObject({ status: 'started' });
    expect(await runFinished).toMatchObject({ status: 'ok' });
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
  // WP 4.1 for WP 5.13: query parameters. The core refuses them until 5.13; the mock inlines them.
  test(
    'binds named and positional params',
    async ({ core, target }) => {
      const connectionId = await openSqlite(core, target);
      const finished = nextEvent(core, 'query.statementFinished');
      const opened = nextEvent(core, 'query.resultOpened');
      const started = await core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: 'SELECT ? AS a, :name AS b',
        sqlOffset: 0,
        params: { '1': 42, name: "Ada's" },
      });
      if (started.status !== 'started') throw new Error('a read starts at once');
      // The statements keep their placeholders; only what runs holds the values.
      expect(started.statements[0]?.sql).toBe('SELECT ? AS a, :name AS b');
      const { resultId } = (await opened).result;
      expect((await core.results.rows({ resultId, offset: 0, limit: 1 })).rows).toEqual([[42, "Ada's"]]);
      expect(await finished).toMatchObject({ status: 'ok', paramsInlined: true });
    },
    { mockOnly: '5.13' },
  );

  test(
    'records params in history',
    async ({ core, target }) => {
      const connectionId = await openSqlite(core, target);
      const runFinished = nextEvent(core, 'query.runFinished');
      await core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: 'SELECT :id AS id, :password AS p',
        sqlOffset: 0,
        params: { id: 7, password: 'hunter2' },
      });
      await runFinished;
      const [entry] = await core.history.search({ connectionId, limit: 1 });
      expect(entry?.params).toEqual({ id: 7, password: '[redacted]' });
      expect(JSON.stringify(entry)).not.toContain('hunter2');
    },
    { mockOnly: '5.13' },
  );

  test('a TaggedValue param crosses the transport', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
    const run = core.query.run({
      connectionId,
      sessionKey: 'tab:contract',
      sql: 'SELECT ? AS big',
      sqlOffset: 0,
      params: { '1': { $t: 'bigint', v: '9007199254740993' } },
    });
    // The params are validated on both; the core then refuses them until WP 5.13, so its SQL never runs.
    if (target === 'core') await expect(run).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    else await expect(run).resolves.toMatchObject({ status: 'started' });
  });
});
