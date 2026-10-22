import { suiteError, type CellValue, type ConsoleEntry, type EventPayload } from '@suite/contracts';
import type { Dialect, DriverDescriptor, FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { windowA } from '../runtime/fakes';
import { setupQuery } from './setup';

// query.run with params (WP 5.13, plan §2.5–§2.7), on the fake driver (parameterStyle 'questionMark'): the driver gets
// the statement with its own placeholders and the values beside it; the events, the gate, history and the console
// log keep the user's placeholders. A driver without parameterStyle gets literals, and the run says so.

interface Call {
  sql: string;
  params: readonly CellValue[] | undefined;
}

/** The fake's descriptor, recording each statement the core sends with its parameters. */
function recording(options: { inline?: boolean; failOn?: string } = {}) {
  const calls: Call[] = [];
  const descriptor = (fake: FakeDriver): DriverDescriptor => ({
    ...fake.descriptor,
    createDialect(server) {
      const dialect = fake.descriptor.createDialect(server);
      if (!options.inline) return dialect;
      const withoutBinding: Dialect = { ...dialect };
      delete withoutBinding.parameterStyle;
      return withoutBinding;
    },
    async connect(params, signal) {
      const session = await fake.descriptor.connect(params, signal);
      const execute = session.execute.bind(session);
      session.execute = (sql, opts) => {
        calls.push({ sql, params: opts.params });
        // A driver error that quotes a value, as Postgres does for bad input.
        if (options.failOn !== undefined && opts.params?.includes(options.failOn))
          return Promise.reject(
            suiteError('QUERY_ERROR', `invalid input syntax for type uuid: "${options.failOn}"`, {
              detail: `value ${options.failOn}`,
              hint: `check ${options.failOn}`,
            }),
          );
        return execute(sql, opts);
      };
      return session;
    },
  });
  return { calls, descriptor };
}

const userCalls = (calls: Call[]) => calls.filter((c) => !c.sql.startsWith('--') && /AS\s/i.test(c.sql));
const consoleEntries = (events: { of(event: string): { payload: unknown }[] }) =>
  events.of('console.entry').map((e) => e.payload as ConsoleEntry);

describe('query.run with params', () => {
  it('binds the values; the statements, events and history keep the placeholders', async () => {
    const { calls, descriptor } = recording();
    const { runToEnd, runner, store } = await setupQuery({ descriptor });
    const sql = 'SELECT :name AS a, ? AS b';
    const outcome = await runToEnd(sql, { params: { name: "Ada's", '1': 42, unused: true } });
    expect(userCalls(calls)).toEqual([{ sql: 'SELECT ? AS a, ? AS b', params: ["Ada's", 42] }]);
    expect(outcome.finished[0]).toMatchObject({ status: 'ok' });
    expect(outcome.finished[0]).not.toHaveProperty('paramsInlined');
    const [entry] = store.history.search({ limit: 1 });
    expect(entry).toMatchObject({ sql, params: { name: "Ada's", '1': 42 } });
    const started = await runner.run(
      { connectionId: 'conn-1', sessionKey: 'tab:t1', sql, sqlOffset: 0, params: { name: 'x', '1': 1 } },
      windowA,
    );
    expect(started).toMatchObject({ status: 'started', statements: [{ sql }] });
  });

  it('sends the values beside the SQL, never in it', async () => {
    const { calls, descriptor } = recording();
    const { runToEnd } = await setupQuery({ descriptor });
    const hostile = "'; DROP TABLE t; --";
    await runToEnd('SELECT :v AS a', { params: { v: hostile } });
    const [call] = userCalls(calls);
    expect(call?.sql).toBe('SELECT ? AS a');
    expect(call?.sql).not.toContain('DROP');
    expect(call?.params).toEqual([hostile]);
  });

  it('inlines with literal() for a driver without parameterStyle, and says so; the console log keeps :name', async () => {
    const { calls, descriptor } = recording({ inline: true });
    const { runToEnd, events } = await setupQuery({ descriptor });
    const outcome = await runToEnd('SELECT :name AS a', { params: { name: "Ada's" } });
    expect(userCalls(calls)).toEqual([{ sql: "SELECT  'Ada''s' AS a", params: undefined }]);
    expect(outcome.finished[0]).toMatchObject({ status: 'ok', paramsInlined: true });
    const logged = consoleEntries(events).filter((e) => e.origin === 'editor');
    expect(logged.map((e) => e.sql)).toEqual(['SELECT :name AS a']);
  });

  it('a token confirms these values only', async () => {
    const { runner } = await setupQuery({ config: { safeMode: 'confirmWrites' } });
    const run = (id: number, confirmationToken?: string) =>
      runner.run(
        {
          connectionId: 'conn-1',
          sessionKey: 'tab:t1',
          sql: 'DELETE FROM t WHERE id = :id',
          sqlOffset: 0,
          params: { id },
          ...(confirmationToken === undefined ? {} : { confirmationToken }),
        },
        windowA,
      );
    const asked = await run(1);
    if (asked.status !== 'needsConfirmation') throw new Error('a write asks at confirmWrites');
    expect(asked.statements[0]?.sql).toBe('DELETE FROM t WHERE id = :id');
    await expect(run(999, asked.token)).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
    const again = await run(1);
    if (again.status !== 'needsConfirmation') throw new Error('asks again');
    await expect(run(1, again.token)).resolves.toMatchObject({ status: 'started' });
  });

  it('a run without params confirms as before', async () => {
    const { runner } = await setupQuery({ config: { safeMode: 'confirmWrites' } });
    const params = {
      connectionId: 'conn-1',
      sessionKey: 'tab:t1' as const,
      sql: 'DELETE FROM t WHERE id = 1',
      sqlOffset: 0,
    };
    const asked = await runner.run(params, windowA);
    if (asked.status !== 'needsConfirmation') throw new Error('a write asks at confirmWrites');
    await expect(
      runner.run({ ...params, params: {}, confirmationToken: asked.token }, windowA),
    ).resolves.toMatchObject({
      status: 'started',
    });
  });

  it("an error lands on the user's text", async () => {
    const { calls, descriptor } = recording();
    const { runToEnd } = await setupQuery({ descriptor });
    const sql = 'SELECT :customer_id, 1/0';
    const outcome = await runToEnd(sql, { params: { customer_id: 7 }, sqlOffset: 100 });
    expect(calls.at(-1)?.sql).toBe('SELECT ?, 1/0');
    const error = outcome.finished[0]?.error;
    expect(error?.position?.offset).toBe(100 + sql.indexOf('/'));
  });

  it('explain wraps the rewritten statement', async () => {
    const { calls, descriptor } = recording();
    const { runToEnd } = await setupQuery({ descriptor });
    await runToEnd('SELECT :a AS a', { params: { a: 1 }, options: { explain: true } });
    expect(calls.filter((c) => c.sql.startsWith('EXPLAIN'))).toEqual([
      { sql: 'EXPLAIN SELECT ? AS a', params: [1] },
    ]);
  });

  it('refuses a missing value before anything runs', async () => {
    const { runner, events } = await setupQuery();
    await expect(
      runner.run(
        {
          connectionId: 'conn-1',
          sessionKey: 'tab:t1',
          sql: 'SELECT :a, :b',
          sqlOffset: 0,
          params: { a: 1 },
        },
        windowA,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'missingParameter', key: 'b' } });
    expect(events.of('query.statementStarted')).toEqual([]);
  });

  it('history records the used params, redacted', async () => {
    const { runToEnd, store } = await setupQuery();
    await runToEnd('SELECT :id AS id, :password AS p', { params: { id: 7, password: 'hunter2', other: 1 } });
    const [entry] = store.history.search({ limit: 1 });
    expect(entry?.params).toEqual({ id: 7, password: '[redacted]' });
    expect(JSON.stringify(entry)).not.toContain('hunter2');
  });

  it('history gives each statement only the parameters it uses (review of #212)', async () => {
    const { runToEnd, store } = await setupQuery();
    await runToEnd('SELECT :a AS a; SELECT :b AS b, :a AS c', { params: { a: 1, b: 2 } });
    const [second, first] = store.history.search({ limit: 2 });
    expect(first?.sql).toBe('SELECT :a AS a');
    expect(first?.params).toEqual({ a: 1 });
    expect(second?.sql).toBe('SELECT :b AS b, :a AS c');
    expect(second?.params).toEqual({ b: 2, a: 1 });
  });

  it('refuses a placeholder outside the parameter styles before anything runs (review of #212)', async () => {
    const { runner, store, events } = await setupQuery();
    store.settings.set('query.parameterStyles', ['colonName']);
    await expect(
      runner.run(
        {
          connectionId: 'conn-1',
          sessionKey: 'tab:t1',
          sql: 'SELECT :x AS a, ? AS b',
          sqlOffset: 0,
          params: { x: 1 },
        },
        windowA,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unreportedPlaceholder', text: '?' } });
    expect(events.of('query.statementStarted')).toEqual([]);
  });

  it('a secret-looking value never reaches the error, history or the console log', async () => {
    const { descriptor } = recording({ failOn: 'hunter2' });
    const { runToEnd, store, events } = await setupQuery({ descriptor });
    const outcome = await runToEnd('SELECT :password AS p', { params: { password: 'hunter2' } });
    const error = outcome.finished[0]?.error as EventPayload<'query.statementFinished'>['error'];
    expect(error?.message).toBe('invalid input syntax for type uuid: "[redacted]"');
    // The hint and the detail too (review of #212).
    expect(error).toMatchObject({ detail: 'value [redacted]', hint: 'check [redacted]' });
    expect(JSON.stringify(store.history.search({ limit: 1 }))).not.toContain('hunter2');
    expect(JSON.stringify(consoleEntries(events))).not.toContain('hunter2');
  });

  it('values the text does not use change nothing', async () => {
    const { calls, descriptor } = recording();
    const { runToEnd, store } = await setupQuery({ descriptor });
    const outcome = await runToEnd('SELECT 1 AS a', { params: { a: 1 } });
    expect(userCalls(calls)).toEqual([{ sql: 'SELECT 1 AS a', params: undefined }]);
    expect(outcome.finished[0]).not.toHaveProperty('paramsInlined');
    expect(store.history.search({ limit: 1 })[0]).not.toHaveProperty('params');
  });
});
