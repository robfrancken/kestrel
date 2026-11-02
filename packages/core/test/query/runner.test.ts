import { suiteError, toPlainSuiteError, type EventPayload, type HistoryEntry } from '@suite/contracts';
import { createFakeDialect, fakeSql, type DriverDescriptor } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { windowA } from '../runtime/fakes';
import { setupQuery, waitForRun } from './setup';

// The query runner (spec 01 §4.2, 02 §5.10) with FakeDriver.

const dialect = createFakeDialect('fake');
const table = { schema: 'public', name: 'items' };
const generate = (rows: number) => fakeSql.generate(table, rows);
const selectAll = dialect.select({
  ref: { connectionId: 'conn-1', database: 'postgres', schema: 'public', name: 'items', kind: 'table' },
  columns: null,
  filters: null,
  sort: [],
  limit: 1_000_000,
  offset: 0,
});

const history = (store: { history: { search(q: { limit: number }): HistoryEntry[] } }) =>
  store.history.search({ limit: 500 });

describe('query.run: splitting and the gate', () => {
  it("returns started at once with the statements split by the driver's dialect", async () => {
    const { runner, events } = await setupQuery();
    const started = await runner.run(
      {
        connectionId: 'conn-1',
        sessionKey: 'tab:t1',
        sql: 'SELECT $$a;b$$ AS x; SELECT 2 AS y',
        sqlOffset: 0,
      },
      windowA,
    );
    expect(started).toMatchObject({
      status: 'started',
      runId: expect.any(String) as string,
      statements: [
        { index: 0, sql: 'SELECT $$a;b$$ AS x', start: 0, classification: { kind: 'read' } },
        { index: 1, sql: 'SELECT 2 AS y', classification: { kind: 'read' } },
      ],
    });
    // Nothing has run yet: the window learns the runId before any event for it.
    expect(events.of('query.statementStarted')).toEqual([]);
  });

  it('asks the gate with origin editor, and runs nothing when it needs confirmation', async () => {
    const { runner, events, runtime } = await setupQuery({ config: { safeMode: 'confirmWrites' } });
    const check = vi.spyOn(runtime.safety, 'check');
    const params = { connectionId: 'conn-1', sessionKey: 'tab:t1' as const, sql: generate(3), sqlOffset: 0 };
    const confirmation = await runner.run(params, windowA);
    expect(confirmation).toMatchObject({ status: 'needsConfirmation', level: 'confirmWrites' });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ origin: 'editor', sessionKey: 'tab:t1' }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events.of('query.statementStarted')).toEqual([]);
    expect(events.of('console.entry')).toEqual([]);
    if (confirmation.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    const started = await runner.run({ ...params, confirmationToken: confirmation.token }, windowA);
    expect(started.status).toBe('started');
  });

  it('rejects NOT_FOUND when the connection is not open', async () => {
    const { runner, runtime } = await setupQuery();
    await runtime.connections.close('conn-1', windowA);
    await expect(
      runner.run({ connectionId: 'conn-1', sessionKey: 'tab:t1', sql: 'SELECT 1', sqlOffset: 0 }, windowA),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('query.run: events', () => {
  it('sends each statement’s events in order, to the origin window only', async () => {
    const { runToEnd } = await setupQuery();
    const run = await runToEnd('SELECT 1 AS a; BEGIN');
    expect(run.events.map((e) => [e.event, e.payload['index'] ?? null])).toEqual([
      ['query.statementStarted', 0],
      ['query.resultOpened', 0],
      ['query.resultProgress', null],
      ['query.statementFinished', 0],
      ['query.statementStarted', 1],
      ['query.statementFinished', 1],
      ['query.runFinished', null],
    ]);
    expect(new Set(run.events.map((e) => (e as { to?: string }).to))).toEqual(new Set([windowA.id]));
    expect(run.finished).toMatchObject([
      { status: 'ok', command: 'SELECT', resultId: expect.any(String) as string, error: null },
      { status: 'ok', command: 'BEGIN', resultId: null },
    ]);
    expect(run.runFinished).toMatchObject({ status: 'ok', durationMs: expect.any(Number) as number });
  });

  it('opens a result with the columns, streams the rows into the store and reports the final count', async () => {
    const { runToEnd, runtime } = await setupQuery();
    await runToEnd(generate(2500));
    const run = await runToEnd(selectAll);
    const opened = run.events.find((e) => e.event === 'query.resultOpened')!
      .payload as EventPayload<'query.resultOpened'>;
    expect(opened.result.columns.map((c) => c.name)).toEqual(['id', 'label']);
    const progress = run.events.filter((e) => e.event === 'query.resultProgress');
    expect(progress.at(-1)?.payload).toEqual({ resultId: opened.result.resultId, rowCount: 2500 });
    expect(runtime.results.info(opened.result.resultId)).toMatchObject({
      rowCount: 2500,
      complete: true,
      truncated: false,
    });
    expect(runtime.results.rows(opened.result.resultId, 2499, 1)).toEqual([[2500, expect.anything()]]);
    // Copied and exported SQL is written for the engine the rows came from (ROB-107), recorded with them (ROB-112).
    expect(runtime.results.sourceOf(opened.result.resultId)).toEqual({
      connectionId: 'conn-1',
      engine: 'fake',
      savedAt: '2026-10-01T00:00:00.000Z',
    });
  });

  it('collects notices', async () => {
    const { runToEnd } = await setupQuery();
    const run = await runToEnd(fakeSql.notice('hello'));
    expect(run.finished[0]?.notices).toEqual(['hello']);
  });
});

describe('query.run: options', () => {
  it('stops at the first error by default, skipping the rest', async () => {
    const { runToEnd } = await setupQuery();
    const run = await runToEnd('SELEC 1; SELECT 2 AS b');
    expect(run.finished.map((f) => f.status)).toEqual(['error', 'skipped']);
    expect(run.finished[1]).toMatchObject({ durationMs: 0, resultId: null, error: null });
    expect(run.runFinished.status).toBe('error');
  });

  it('runs on after an error with stopOnError off, from the option or else the setting', async () => {
    const { runToEnd, store } = await setupQuery();
    let run = await runToEnd('SELEC 1; SELECT 2 AS b', { options: { stopOnError: false } });
    expect(run.finished.map((f) => f.status)).toEqual(['error', 'ok']);
    expect(run.runFinished.status).toBe('error');
    store.settings.set('query.stopOnError', false);
    run = await runToEnd('SELEC 1; SELECT 2 AS b');
    expect(run.finished.map((f) => f.status)).toEqual(['error', 'ok']);
    run = await runToEnd('SELEC 1; SELECT 2 AS b', { options: { stopOnError: true } });
    expect(run.finished.map((f) => f.status)).toEqual(['error', 'skipped']);
  });

  it('stops fetching at maxRows and marks the result truncated (option, else the setting; 0 = no limit)', async () => {
    const { runToEnd, runtime, store } = await setupQuery();
    await runToEnd(generate(50));
    const resultOf = (run: Awaited<ReturnType<typeof runToEnd>>) =>
      runtime.results.info(run.finished[0]!.resultId!);
    let run = await runToEnd(selectAll, { options: { maxRows: 10 } });
    expect(run.finished[0]?.status).toBe('ok');
    expect(resultOf(run)).toMatchObject({ rowCount: 10, truncated: true, complete: true });
    store.settings.set('query.maxResultRows', 20);
    run = await runToEnd(selectAll);
    expect(resultOf(run)).toMatchObject({ rowCount: 20, truncated: true });
    run = await runToEnd(selectAll, { options: { maxRows: 0 } });
    expect(resultOf(run)).toMatchObject({ rowCount: 50, truncated: false });
    run = await runToEnd(selectAll, { options: { maxRows: 50 } });
    expect(resultOf(run)).toMatchObject({ rowCount: 50, truncated: false });
  });

  it('wraps each statement with the dialect’s EXPLAIN', async () => {
    const { runToEnd, events } = await setupQuery();
    const run = await runToEnd('SELECT 1 AS a', { options: { explain: true } });
    expect(run.finished[0]).toMatchObject({ status: 'ok', command: 'EXPLAIN' });
    const consoleEntry = events.of('console.entry').at(-1)?.payload as EventPayload<'console.entry'>;
    expect(consoleEntry.sql).toBe('EXPLAIN SELECT 1 AS a');
  });
});

describe('query.run: statement timeout', () => {
  it("reports the driver's own timeout as TIMEOUT", async () => {
    const { runToEnd, store, runtime } = await setupQuery();
    store.settings.set('query.statementTimeoutSeconds', 1);
    // The setting reaches the driver when a session connects.
    await runtime.connections.close('conn-1', windowA);
    await runtime.connections.open('conn-1', windowA);
    const run = await runToEnd(fakeSql.sleep(5));
    expect(run.finished[0]).toMatchObject({ status: 'error', error: { code: 'TIMEOUT' } });
  });

  it('times the statement out in the core when the driver does not', async () => {
    const ignoresTimeout = (fake: { descriptor: DriverDescriptor }): DriverDescriptor => ({
      ...fake.descriptor,
      connect: (params, signal) => fake.descriptor.connect({ ...params, statementTimeoutMs: null }, signal),
    });
    const { runToEnd, store } = await setupQuery({
      descriptor: ignoresTimeout,
      runner: { timeoutGraceMs: 50 },
    });
    store.settings.set('query.statementTimeoutSeconds', 1);
    const started = Date.now();
    const run = await runToEnd(`${fakeSql.sleep(5)}; SELECT 1 AS a`);
    expect(Date.now() - started).toBeLessThan(2500);
    expect(run.finished).toMatchObject([
      { status: 'error', error: { code: 'TIMEOUT' } },
      { status: 'skipped' },
    ]);
  });
});

describe('query.run: error positions', () => {
  it('maps a statement-relative position to the editor with sqlOffset', async () => {
    const { runToEnd } = await setupQuery();
    const sql = "SELECT '😀' AS a;\n  SELEC 2";
    const run = await runToEnd(sql, { sqlOffset: 40 });
    const at = sql.indexOf('SELEC 2');
    expect(run.finished[1]?.error?.position).toEqual({ offset: 40 + at, line: 2, column: 3 });
  });
});

describe('query.run: history, console, schema and session state', () => {
  it('adds one history entry and one console.entry per executed statement', async () => {
    const { runToEnd, store, events } = await setupQuery({ config: { name: 'Orders' } });
    await runToEnd('SELECT 1 AS a; SELEC 2; SELECT 3 AS c');
    const entries = history(store);
    expect(entries).toHaveLength(2);
    expect(entries.find((e) => e.status === 'ok')).toMatchObject({
      connectionId: 'conn-1',
      connectionName: 'Orders',
      database: 'postgres',
      sql: 'SELECT 1 AS a',
      origin: 'editor',
      rowCount: 1,
      rowsAffected: null,
      errorMessage: null,
      durationMs: expect.any(Number) as number,
    });
    expect(entries.find((e) => e.status === 'error')).toMatchObject({
      sql: 'SELEC 2',
      rowCount: null,
      errorMessage: expect.stringContaining('syntax error') as string,
    });
    const consoleEntries = events.of('console.entry').map((e) => e.payload as EventPayload<'console.entry'>);
    expect(consoleEntries.filter((e) => e.origin === 'editor').map((e) => e.sql)).toEqual([
      'SELECT 1 AS a',
      'SELEC 2',
    ]);
  });

  it('origin ai reaches the gate, the console entry and history (WP 5.17)', async () => {
    const { runToEnd, store, events, runtime } = await setupQuery();
    const check = vi.spyOn(runtime.safety, 'check');
    await runToEnd('SELECT 1 AS a', { origin: 'ai' });
    expect(check).toHaveBeenCalledWith(expect.objectContaining({ origin: 'ai' }));
    expect(history(store)).toEqual([expect.objectContaining({ sql: 'SELECT 1 AS a', origin: 'ai' })]);
    const consoleEntries = events.of('console.entry').map((e) => e.payload as EventPayload<'console.entry'>);
    expect(consoleEntries.map((e) => [e.origin, e.sql])).toEqual([['ai', 'SELECT 1 AS a']]);
  });

  it('origin ai asks for a write at level off, and the token runs it as ai', async () => {
    const { runner, runtime } = await setupQuery();
    const check = vi.spyOn(runtime.safety, 'check');
    const params = { connectionId: 'conn-1', sessionKey: 'tab:t1' as const, sql: generate(3), sqlOffset: 0 };
    await expect(runner.run(params, windowA)).resolves.toMatchObject({ status: 'started' });
    const asked = await runner.run({ ...params, origin: 'ai' }, windowA);
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    await expect(
      runner.run({ ...params, origin: 'ai', confirmationToken: asked.token }, windowA),
    ).resolves.toMatchObject({
      status: 'started',
    });
    expect(check.mock.calls.map(([input]) => input.origin)).toEqual(['editor', 'ai', 'ai']);
  });

  it('runs in the database asked for', async () => {
    const { runToEnd, store } = await setupQuery({ fake: { databases: ['postgres', 'other'] } });
    await runToEnd('SELECT 1 AS a', { database: 'other' });
    expect(history(store)[0]?.database).toBe('other');
  });

  it('invalidates cached structure after DDL, whether it succeeded or failed', async () => {
    const { runToEnd, runtime, events, fake } = await setupQuery();
    const invalidate = vi.spyOn(runtimeInternals(runtime).connections, 'invalidate');
    await runToEnd(generate(3));
    expect(invalidate).toHaveBeenCalledWith('conn-1');
    expect(events.of('schema.invalidated').map((e) => e.payload)).toEqual([
      { connectionId: 'conn-1', database: 'postgres', schema: 'public', ref: null },
    ]);
    fake.server.failures.execute = (sql) =>
      sql.startsWith('CREATE') ? toPlainSuiteError(suiteError('QUERY_ERROR', 'disk full')) : null;
    const run = await runToEnd(fakeSql.generate({ schema: 'public', name: 'more' }, 1));
    expect(run.finished[0]?.status).toBe('error');
    expect(invalidate).toHaveBeenCalledTimes(2);
    expect(events.of('schema.invalidated')).toHaveLength(2);
    await runToEnd('SELECT 1 AS a');
    expect(events.of('schema.invalidated')).toHaveLength(2);
  });

  it("broadcasts the session's state, with its transaction, after each statement", async () => {
    const { runToEnd, events } = await setupQuery();
    await runToEnd('BEGIN; SELECT 1 AS a; ROLLBACK');
    const states = events
      .of('session.state')
      .map((e) => e.payload as EventPayload<'session.state'>)
      .filter((s) => s.sessionKey === 'tab:t1');
    expect(states.map((s) => s.transaction)).toEqual(['active', 'active', 'idle']);
    expect(states.at(-1)).toMatchObject({ open: true, database: 'postgres' });
  });
});

describe('query.run: failures arrive as events', () => {
  it('reports a session that cannot connect as a failed statement, never as a rejected run', async () => {
    const { runToEnd, fake } = await setupQuery();
    fake.server.failures.connect = toPlainSuiteError(suiteError('CONNECTION_REFUSED', 'refused'));
    const run = await runToEnd('SELECT 1 AS a; SELECT 2 AS b');
    expect(run.finished).toMatchObject([
      { status: 'error', error: { code: 'CONNECTION_REFUSED' } },
      { status: 'skipped' },
    ]);
    expect(run.runFinished.status).toBe('error');
  });
});

describe('createRuntime', () => {
  it('registers a query runner in the runtime internals', async () => {
    const { runtime, events } = await setupQuery();
    const { queries } = runtimeInternals(runtime);
    const started = await queries.run(
      { connectionId: 'conn-1', sessionKey: 'tab:t1', sql: 'SELECT 1 AS a', sqlOffset: 0 },
      windowA,
    );
    if (started.status !== 'started') throw new Error('expected the run to start');
    await expect(waitForRun(events, started.runId)).resolves.toMatchObject({ runFinished: { status: 'ok' } });
  });
});
