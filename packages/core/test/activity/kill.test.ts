import { suiteError, type StatementSummary } from '@suite/contracts';
import { fakeSql } from '@suite/driver-api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KILL_TIMEOUT_MS, killSummary, killTargetOf } from '#core/activity/kill';
import { answering, serverProcess, setupActivity, withMembers, withProcesses } from './support';

// activity.kill (WP 5.10 plan §2.5–§2.6, Tasks 4.2 and 4.3): only an id the core listed for the connection, still the
// same session and never one of its own; the dialect's statement, classified by the core (a cancel is a write,
// ending a session destructive data loss) and gated under origin `admin` with the target named; then run on a
// short-lived connection of its own and recorded once in the console log.

afterEach(() => {
  vi.useRealTimers();
});

const summary = (
  sql: string,
  overrides: Partial<StatementSummary['classification']> = {},
): StatementSummary => ({
  index: 0,
  sql,
  start: 0,
  end: sql.length,
  classification: { kind: 'read', destructive: false, reasons: [], returnsRows: true, ...overrides },
});

describe('killSummary', () => {
  it('makes a cancel a plain write, whatever the classifier said', () => {
    expect(killSummary([summary("SELECT fake_cancel('7')")], 'query').classification).toEqual({
      kind: 'write',
      destructive: false,
      reasons: [],
      returnsRows: true,
    });
  });

  it('makes ending a session destructive, as data loss', () => {
    expect(
      killSummary([summary('KILL 7', { kind: 'unknown', reasons: ['unknownStatement'] })], 'connection')
        .classification,
    ).toMatchObject({ kind: 'write', destructive: true, reasons: ['dataLoss'] });
  });

  it('refuses a kill that is not exactly one statement: a driver bug', () => {
    expect(() => killSummary([], 'query')).toThrow(expect.objectContaining({ code: 'INTERNAL' }));
    expect(() => killSummary([summary('KILL 1'), summary('KILL 2')], 'query')).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }),
    );
  });
});

describe('killTargetOf', () => {
  it('names the session, its query cut to 500 characters', () => {
    expect(killTargetOf(serverProcess('7', { query: 'x'.repeat(600) }))).toEqual({
      id: '7',
      user: 'bob',
      database: 'postgres',
      query: 'x'.repeat(500),
      queryTruncated: true,
    });
    expect(killTargetOf(serverProcess('7', { query: 'SELECT 1', queryTruncated: true })).queryTruncated).toBe(
      true,
    );
    expect(killTargetOf(serverProcess('7', { query: null }))).toMatchObject({
      query: null,
      queryTruncated: false,
    });
  });

  it('never ends the cut inside a surrogate pair', () => {
    const query = `${'x'.repeat(499)}🦄tail`;
    expect(killTargetOf(serverProcess('7', { query })).query).toBe('x'.repeat(499));
  });
});

describe('activity.kill', () => {
  it('refuses an id it never listed, running nothing', async () => {
    const t = await setupActivity();
    const { id, stop } = await t.running();
    await expect(t.kill(id, 'query')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notListed' },
    });
    expect(t.consoleEntries('admin')).toEqual([]);
    expect(t.fake.server.session(id)?.statement()).not.toBeNull();
    await stop();
  });

  it('refuses a session that ended since the list', async () => {
    const t = await setupActivity();
    const other = await t.otherClient();
    await t.list();
    await other.close();
    await expect(t.kill(other.backendId ?? '', 'connection')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'processGone' },
    });
  });

  it('refuses an id that now belongs to another session, running nothing', async () => {
    const reused = { started: '2026-10-22T10:00:00.000Z' };
    const t = await setupActivity({
      descriptor: withMembers((fake) => ({
        processList: async (session, opts) => {
          const list = (await fake.descriptor.processList?.(session, opts)) ?? [];
          return [...list, serverProcess('9001', { backendStartedAt: reused.started })];
        },
      })),
    });
    await t.list();
    reused.started = '2026-10-22T11:00:00.000Z';
    await expect(t.kill('9001', 'connection')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'processGone' },
    });
    expect(t.consoleEntries('admin')).toEqual([]);
  });

  it("refuses one of the connection's own sessions", async () => {
    const t = await setupActivity();
    await t.runToEnd('SELECT 1');
    const tab = await t.internals.connections.session('conn-1', 'tab:t1');
    await t.list();
    await expect(t.kill(tab.driver.backendId ?? '', 'query')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'ownSession' },
    });
  });

  it('on production, ending a session asks for the typed name and names the target', async () => {
    const t = await setupActivity();
    t.configure({ environment: 'production', safeMode: 'default' });
    const { id, other, outcome } = await t.running();
    await t.list();
    const asked = await t.kill(id, 'connection');
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(asked).toMatchObject({ requireTypedName: true, environment: 'production', process: { id } });
    expect(asked.process?.query).toBe(fakeSql.sleep(30));
    // The statement ends only the session that started when the list said (review of #198).
    const dialect = t.internals.connections.ready('conn-1').dialect();
    const backendStartedAt = t.fake.server.session(id)?.startedAt;
    expect(asked.statements.map((statement) => statement.sql)).toEqual([
      dialect.kill?.({ processId: id, mode: 'connection', backendStartedAt }),
    ]);
    expect(asked.statements[0]?.sql).toContain(String(backendStartedAt));
    expect(asked.statements[0]?.classification.reasons).toEqual(['dataLoss']);

    await expect(t.kill(id, 'connection', asked.token)).resolves.toEqual({ status: 'done' });
    expect(other.isAlive()).toBe(false);
    expect(await outcome).toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('on production, cancelling a query asks without the typed name, and stops only the query', async () => {
    const t = await setupActivity();
    t.configure({ environment: 'production', safeMode: 'default' });
    const { id, other, outcome } = await t.running();
    await t.list();
    const asked = await t.kill(id, 'query');
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(asked.requireTypedName).toBe(false);
    await expect(t.kill(id, 'query', asked.token)).resolves.toEqual({ status: 'done' });
    expect(await outcome).toMatchObject({ code: 'CANCELLED' });
    expect(other.isAlive()).toBe(true);
    await other.close();
  });

  it("a cancel's token never ends the session", async () => {
    const t = await setupActivity();
    t.configure({ environment: 'production', safeMode: 'default' });
    const { id, other, stop } = await t.running();
    await t.list();
    const asked = await t.kill(id, 'query');
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    await expect(t.kill(id, 'connection', asked.token)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    expect(other.isAlive()).toBe(true);
    await stop();
  });

  it.each(['query', 'connection'] as const)('readOnly rejects %s, running nothing', async (mode) => {
    const t = await setupActivity();
    t.configure({ safeMode: 'readOnly' });
    const { id, stop } = await t.running();
    await t.list();
    await expect(t.kill(id, mode)).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    expect(t.fake.server.session(id)?.statement()).not.toBeNull();
    await stop();
  });

  it('allows a cancel on a development connection without asking, and asks before ending a session', async () => {
    const t = await setupActivity();
    t.configure({ environment: 'development', safeMode: 'default' });
    const { id, other, outcome } = await t.running();
    await t.list();
    expect(await t.kill(id, 'query')).toEqual({ status: 'done' });
    expect(await outcome).toMatchObject({ code: 'CANCELLED' });
    expect(await t.kill(id, 'connection')).toMatchObject({
      status: 'needsConfirmation',
      requireTypedName: false,
    });
    await other.close();
  });

  it('runs on a short-lived connection of its own, closed afterwards', async () => {
    const t = await setupActivity();
    const victim = await t.otherClient();
    await t.list();
    const before = t.fake.server.openSessions();
    expect(await t.kill(victim.backendId ?? '', 'connection')).toEqual({ status: 'done' });
    expect(victim.isAlive()).toBe(false);
    expect(t.fake.server.openSessions()).toBe(before - 1);
  });

  it('records one admin console entry with the statement', async () => {
    const t = await setupActivity();
    const victim = await t.otherClient();
    const backendStartedAt = t.fake.server.session(victim.backendId ?? '')?.startedAt;
    await t.list();
    await t.kill(victim.backendId ?? '', 'connection');
    const dialect = t.internals.connections.ready('conn-1').dialect();
    expect(t.consoleEntries('admin')).toEqual([
      expect.objectContaining({
        sql: dialect.kill?.({ processId: victim.backendId ?? '', mode: 'connection', backendStartedAt }),
        sessionKey: 'meta',
        status: 'ok',
      }),
    ]);
  });

  it('passes the missing privilege through, and records the failure', async () => {
    const t = await setupActivity();
    const victim = await t.otherClient();
    await t.list();
    t.fake.server.failures.execute = (sql) =>
      sql.includes('fake_terminate')
        ? {
            code: 'QUERY_ERROR',
            message: 'permission denied to terminate process',
            retryable: false,
            data: { reason: 'missingPrivilege', privilege: 'superuser' },
          }
        : null;
    await expect(t.kill(victim.backendId ?? '', 'connection')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { reason: 'missingPrivilege', privilege: 'superuser' },
    });
    expect(t.consoleEntries('admin')).toEqual([
      expect.objectContaining({ status: 'error', error: 'permission denied to terminate process' }),
    ]);
    expect(victim.isAlive()).toBe(true);
  });

  it('a false answer means the session was already gone', async () => {
    const t = await setupActivity({
      descriptor: withMembers(
        answering((sql, opts) =>
          sql.includes('fake_cancel')
            ? opts.onRows([[false]]).then(() => ({
                returnedRows: true,
                rowsAffected: null,
                command: 'SELECT',
                lastInsertId: null,
              }))
            : null,
        ),
      ),
    });
    const victim = await t.otherClient();
    await t.list();
    await expect(t.kill(victim.backendId ?? '', 'query')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'processGone' },
    });
  });

  it.each([
    ['query', 'Cancelling the query took longer than 10 s.'],
    ['connection', 'Ending the session took longer than 10 s.'],
  ] as const)(
    'gives up on %s after KILL_TIMEOUT_MS, with TIMEOUT naming the action',
    async (mode, message) => {
      let hang = false;
      const t = await setupActivity({
        descriptor: withMembers((fake) => ({
          connect: (params, signal) =>
            hang
              ? new Promise((_, reject) =>
                  signal.addEventListener('abort', () => reject(suiteError('CANCELLED', 'Cancelled')), {
                    once: true,
                  }),
                )
              : fake.descriptor.connect(params, signal),
        })),
      });
      const victim = await t.otherClient();
      await t.list();
      hang = true;
      vi.useFakeTimers();
      const killed = t.kill(victim.backendId ?? '', mode);
      const outcome = expect(killed).rejects.toMatchObject({ code: 'TIMEOUT', message });
      await vi.advanceTimersByTimeAsync(KILL_TIMEOUT_MS + 10);
      await outcome;
      expect(victim.isAlive()).toBe(true);
    },
  );

  it('a confirmation for one session never ends another that took its pid (review of #198)', async () => {
    // The probe: the user asks to end pid 9001 (session A) on production, and the dialog names A. While it is open, A
    // ends and the server gives 9001 to session B, which a poll lists. A's token must not end B.
    const target = { started: '2026-10-22T10:00:00.000Z', query: 'SELECT session_a()' };
    const t = await setupActivity({
      descriptor: withProcesses(() => [
        serverProcess('9001', { backendStartedAt: target.started, query: target.query }),
      ]),
    });
    t.configure({ environment: 'production', safeMode: 'default' });
    await t.list();
    const asked = await t.kill('9001', 'connection');
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(asked.process?.query).toBe('SELECT session_a()');

    Object.assign(target, { started: '2026-10-22T11:00:00.000Z', query: 'SELECT session_b()' });
    await t.list();
    await expect(t.kill('9001', 'connection', asked.token)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    expect(t.consoleEntries('admin')).toEqual([]);
    // B can be ended too, once the user has confirmed B itself.
    expect(await t.kill('9001', 'connection')).toMatchObject({
      status: 'needsConfirmation',
      process: { id: '9001', query: 'SELECT session_b()' },
    });
  });

  it("opens its connection as every session opens, the connection's startup SQL first (review of #198)", async () => {
    const t = await setupActivity({ config: { startupSql: 'SELECT 1 AS startup_ran' } });
    const victim = await t.otherClient();
    await t.list();
    expect(await t.kill(victim.backendId ?? '', 'connection')).toEqual({ status: 'done' });
    const startup = t.consoleEntries('startup').filter((entry) => entry.sessionKey.startsWith('job:kill:'));
    expect(startup.map((entry) => entry.sql)).toEqual(['SELECT 1 AS startup_ran']);
    expect(victim.isAlive()).toBe(false);
  });
});
