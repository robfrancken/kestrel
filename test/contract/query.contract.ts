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

  // WP 5.5 (2.46.0): a driver whose server reports progress (ClickHouse) sends it while the statement runs. The mock
  // reports it for `-- mock:progress=MS`; the core does once the ClickHouse driver is in (WP 5.5 PR 7).
  test(
    'reports the server’s progress while a statement runs',
    async ({ core, target }) => {
      const connectionId = await openSqlite(core, target);
      const progress = nextEvent(core, 'query.statementProgress');
      const runFinished = nextEvent(core, 'query.runFinished');
      const started = await core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: '-- mock:progress=300\nSELECT 1 AS a',
        sqlOffset: 0,
      });
      if (started.status !== 'started') throw new Error('The run did not start');
      expect(await progress).toMatchObject({
        runId: started.runId,
        index: 0,
        progress: { readRows: expect.any(Number) as number, totalRows: expect.any(Number) as number },
      });
      expect(await runFinished).toMatchObject({ runId: started.runId, status: 'ok' });
    },
    { mockOnly: '5.5' },
  );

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
  // WP 5.13: query parameters. The core binds them where the driver can, and writes them in with the driver's
  // literal() where it can't (paramsInlined); the statements, history and the gate keep the placeholders.
  test('binds named and positional params', async ({ core, target }) => {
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
    // Rows stream in after resultOpened; the statement has finished once they all have.
    expect(await finished).toMatchObject({ status: 'ok' });
    expect((await core.results.rows({ resultId, offset: 0, limit: 1 })).rows).toEqual([[42, "Ada's"]]);
  });

  test('records params in history', async ({ core, target }) => {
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
  });

  test('a TaggedValue param crosses the transport', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
    const runFinished = nextEvent(core, 'query.runFinished');
    await expect(
      core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: 'SELECT ? AS big',
        sqlOffset: 0,
        params: { '1': { $t: 'bigint', v: '9007199254740993' } },
      }),
    ).resolves.toMatchObject({ status: 'started' });
    await runFinished;
  });

  test('refuses a parameter without a value, before anything runs', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
    await expect(
      core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: 'SELECT :a AS a, :b AS b',
        sqlOffset: 0,
        params: { a: 1 },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'missingParameter', key: 'b' } });
  });

  test('refuses a placeholder outside the parameter styles, before anything runs', async ({
    core,
    target,
  }) => {
    const connectionId = await openSqlite(core, target);
    await core.settings.set({ key: 'query.parameterStyles', value: ['colonName'] });
    try {
      await expect(
        core.query.run({
          connectionId,
          sessionKey: 'tab:contract',
          sql: 'SELECT :x AS a, ? AS b',
          sqlOffset: 0,
          params: { x: 1 },
        }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'unreportedPlaceholder', text: '?' },
      });
    } finally {
      await core.settings.reset({ keys: ['query.parameterStyles'] });
    }
  });

  test('a confirmation covers the values it was given', async ({ core, target }) => {
    const { connectionId } = await withItems(core, target, 2);
    await setSafeMode(core, connectionId, 'confirmWrites');
    const ask = (id: number, confirmationToken?: string) =>
      core.query.run({
        connectionId,
        sessionKey: 'tab:contract',
        sql: 'DELETE FROM contract_items WHERE id = :id',
        sqlOffset: 0,
        params: { id },
        ...(confirmationToken === undefined ? {} : { confirmationToken }),
      });
    const asked = await ask(1);
    if (asked.status !== 'needsConfirmation') throw new Error('confirmWrites asks for a DELETE');
    expect(asked.statements[0]?.sql).toBe('DELETE FROM contract_items WHERE id = :id');
    await expect(ask(999, asked.token)).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
    const again = await ask(1);
    if (again.status !== 'needsConfirmation') throw new Error('it asks again');
    const runFinished = nextEvent(core, 'query.runFinished');
    await expect(ask(1, again.token)).resolves.toMatchObject({ status: 'started' });
    await runFinished;
  });
  // WP 5.17 (2.42.0): text the user accepted from the AI runs with origin ai.
  test('a run with origin ai is recorded with origin ai', async ({ core, target }) => {
    const connectionId = await openSqlite(core, target);
    await setSafeMode(core, connectionId, 'off');
    const runFinished = nextEvent(core, 'query.runFinished');
    const entry = nextEvent(core, 'console.entry');
    const started = await core.query.run({
      connectionId,
      sessionKey: 'tab:contract',
      sql: 'SELECT 42 AS ai_answer',
      sqlOffset: 0,
      origin: 'ai',
    });
    expect(started.status).toBe('started');
    await runFinished;
    expect(await entry).toMatchObject({ origin: 'ai', sql: 'SELECT 42 AS ai_answer' });
    const history = await core.history.search({ connectionId, limit: 10 });
    expect(history.find((h) => h.sql === 'SELECT 42 AS ai_answer')).toMatchObject({ origin: 'ai' });
  });

  test('origin ai asks for a write at level off; the same write typed runs', async ({ core, target }) => {
    const { connectionId } = await withItems(core, target, 1);
    await setSafeMode(core, connectionId, 'off');
    const write = {
      connectionId,
      sessionKey: 'tab:contract' as const,
      sql: "UPDATE contract_items SET label = 'ai' WHERE id = 1",
      sqlOffset: 0,
    };
    const asked = await core.query.run({ ...write, origin: 'ai' });
    expect(asked).toMatchObject({ status: 'needsConfirmation', level: 'off' });
    if (asked.status !== 'needsConfirmation') return;
    const runFinished = nextEvent(core, 'query.runFinished');
    await expect(
      core.query.run({ ...write, origin: 'ai', confirmationToken: asked.token }),
    ).resolves.toMatchObject({
      status: 'started',
    });
    await runFinished;
    const typedFinished = nextEvent(core, 'query.runFinished');
    await expect(core.query.run(write)).resolves.toMatchObject({ status: 'started' });
    await typedFinished;
  });
});
