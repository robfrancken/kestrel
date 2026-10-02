import type { CoreClient } from '@freetable/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ids, open, record, setup, until } from './helpers';

// query.run (spec 02 §5.10, 01 §4.2) and the mock's magic comments (spec 03 §13).

let core: CoreClient;
let close: () => void;
beforeEach(async () => {
  ({ core, close } = setup());
  await open(core, ids.localSqlite);
  await open(core, ids.prodEu);
});
afterEach(() => close());

const QUERY_EVENTS = [
  'query.statementStarted',
  'query.resultOpened',
  'query.resultProgress',
  'query.statementFinished',
  'query.runFinished',
] as const;

async function run(
  sql: string,
  extra: {
    connectionId?: string;
    sqlOffset?: number;
    options?: { stopOnError?: boolean };
    confirmationToken?: string;
  } = {},
) {
  const events = record(core, [...QUERY_EVENTS]);
  const started = await core.query.run({
    connectionId: extra.connectionId ?? ids.localSqlite,
    sessionKey: 'tab:q',
    sql,
    sqlOffset: extra.sqlOffset ?? 0,
    ...(extra.options ? { options: extra.options } : {}),
    ...(extra.confirmationToken ? { confirmationToken: extra.confirmationToken } : {}),
  });
  if (started.status === 'started') await until(() => events.some((e) => e.name === 'query.runFinished'));
  return { started, events };
}

describe('query.run', () => {
  it('serves SELECT … FROM a fixture table with LIMIT, emitting the full event sequence', async () => {
    const { started, events } = await run('SELECT * FROM customers LIMIT 3');
    expect(started).toMatchObject({
      status: 'started',
      statements: [{ index: 0, sql: 'SELECT * FROM customers LIMIT 3' }],
    });
    expect(events.map((e) => e.name)).toEqual([...QUERY_EVENTS]);
    const opened = events.find((e) => e.name === 'query.resultOpened')?.payload as {
      result: { resultId: string; rowCount: number };
    };
    expect(opened.result.rowCount).toBe(3);
    const { rows } = await core.results.rows({ resultId: opened.result.resultId, offset: 0, limit: 10 });
    expect(rows.map((r) => r[0])).toEqual([1, 2, 3]);
  });

  it('obeys mock:rows, mock:notice and mock:delay', async () => {
    const t0 = Date.now();
    const { events } = await run(
      '-- mock:rows=25\n-- mock:notice=hello there\n-- mock:delay=60\nSELECT whatever',
    );
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
    const finished = events.find((e) => e.name === 'query.statementFinished')?.payload as {
      notices: string[];
      resultId: string;
    };
    expect(finished.notices).toEqual(['hello there']);
    expect((await core.results.info({ resultId: finished.resultId })).rowCount).toBe(25);
  });

  it('fails a statement with mock:error and skips the rest when stopOnError', async () => {
    const { events } = await run('SELECT 1;\n-- mock:error=TIMEOUT\nSELECT 2;\nSELECT 3');
    const statuses = events
      .filter((e) => e.name === 'query.statementFinished')
      .map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(['ok', 'error', 'skipped']);
    expect(events.at(-1)?.payload).toMatchObject({ status: 'error' });
  });

  it('keeps going after an error when stopOnError is false', async () => {
    const { events } = await run('SELECT * FROM nope; SELECT 2', { options: { stopOnError: false } });
    const statuses = events
      .filter((e) => e.name === 'query.statementFinished')
      .map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(['error', 'ok']);
  });

  it('reports an unknown table like the engine, positioned in the editor', async () => {
    const sql = 'SELECT 1;\nSELECT * FROM custmers';
    const { events } = await run(sql, { sqlOffset: 100 });
    const error = events
      .filter((e) => e.name === 'query.statementFinished')
      .map((e) => (e.payload as { error: unknown }).error)[1];
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      message: 'no such table: custmers',
      position: { offset: 100 + sql.indexOf('custmers'), line: 2, column: 15 },
    });
  });

  it('cancels a running statement and skips the rest', async () => {
    const events = record(core, ['query.statementFinished', 'query.runFinished']);
    const started = await core.query.run({
      connectionId: ids.localSqlite,
      sessionKey: 'tab:q',
      sql: 'SELECT pg_sleep(30); SELECT 1',
      sqlOffset: 0,
    });
    if (started.status !== 'started') throw new Error('expected a run');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await core.query.cancel({ runId: started.runId });
    await until(() => events.some((e) => e.name === 'query.runFinished'));
    expect(events.map((e) => (e.payload as { status: string }).status)).toEqual([
      'cancelled',
      'skipped',
      'cancelled',
    ]);
  });

  it('records each statement in history and the console log', async () => {
    const console = record(core, ['console.entry']);
    await run('SELECT 1; SELECT 2');
    expect(console.map((e) => e.payload.sql)).toEqual(['SELECT 1', 'SELECT 2']);
    const history = await core.history.search({ connectionId: ids.localSqlite, limit: 5 });
    expect(history.map((h) => h.sql).sort()).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('streams a huge result in at most 10 progress steps', async () => {
    const { events } = await run('-- mock:rows=100000\nSELECT big');
    const progress = events
      .filter((e) => e.name === 'query.resultProgress')
      .map((e) => (e.payload as { rowCount: number }).rowCount);
    expect(progress.length).toBeLessThanOrEqual(10);
    expect(progress.at(-1)).toBe(100_000);
  });
});

describe('the safety gate in query.run', () => {
  it('asks to confirm writes on production, accepts the token once, and refuses it twice', async () => {
    const first = await run("UPDATE orders SET status = 'paid' WHERE id = 1", { connectionId: ids.prodEu });
    expect(first.started).toMatchObject({
      status: 'needsConfirmation',
      level: 'confirmWrites',
      environment: 'production',
      connectionName: 'prod-eu',
      requireTypedName: false,
    });
    const token = (first.started as { token: string }).token;
    const second = await run("UPDATE orders SET status = 'paid' WHERE id = 1", {
      connectionId: ids.prodEu,
      confirmationToken: token,
    });
    expect(second.started.status).toBe('started');
    await expect(
      core.query.run({
        connectionId: ids.prodEu,
        sessionKey: 'tab:q',
        sql: "UPDATE orders SET status = 'paid' WHERE id = 1",
        sqlOffset: 0,
        confirmationToken: token,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('requires the typed name for destructive statements on production', async () => {
    const { started } = await run('DELETE FROM orders', { connectionId: ids.prodEu });
    expect(started).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
  });

  it('refuses a token for different statements', async () => {
    const { started } = await run('DELETE FROM orders WHERE id = 1', { connectionId: ids.prodEu });
    await expect(
      core.query.run({
        connectionId: ids.prodEu,
        sessionKey: 'tab:q',
        sql: 'DELETE FROM orders',
        sqlOffset: 0,
        confirmationToken: (started as { token: string }).token,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('rejects writes at level readOnly and lets reads through', async () => {
    const config = await core.connections.get({ id: ids.localSqlite });
    await core.connections.save({ draft: { ...config, safeMode: 'readOnly' } });
    await expect(run('INSERT INTO orders (id) VALUES (1)')).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect((await run('SELECT 1')).started.status).toBe('started');
  });

  it('lets reads run on production without asking', async () => {
    expect((await run('SELECT * FROM orders LIMIT 1', { connectionId: ids.prodEu })).started.status).toBe(
      'started',
    );
  });
});
