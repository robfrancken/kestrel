import { randomBytes } from 'node:crypto';

import {
  ServerLockSchema,
  ServerProcessSchema,
  ServerStatusSchema,
  type KillMode,
  type ServerProcess,
} from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  locksPostgres,
  processListPostgres,
  serverStatusPostgres,
  serverVariablesPostgres,
} from '../src/activity';
import { postgresDialectFor } from '../src/dialect';
import type { PostgresSession } from '../src/session';
import { SETUP_SQL } from './conformance.fixture';
import { run, scratchDatabase, SERVERS, type Server } from './support';

// Server activity against the published servers (WP 5.10 plan, Tasks 2.1 and 2.2; needs pnpm test:env:up, so it
// runs in the daily dev run). One session holds a row lock in an open transaction and another waits for it: the list
// shows the chain and the locks, a cancel stops only the waiter's statement, and ending the holder frees the row. Two
// login roles show what a plain account sees and may end. The conformance `activity` group covers the rest.

const ROW = 'UPDATE suite_customers SET name = $who WHERE id = 1';
const update = (who: string): string => ROW.replace('$who', `'${who}'`);

/** Retries `attempt` until it resolves, for state another session reaches on its own time. */
async function eventually<T>(attempt: () => Promise<T>, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}

describe.each(SERVERS)('server activity on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let observer: PostgresSession;
  const sessions: PostgresSession[] = [];
  const suffix = randomBytes(4).toString('hex');
  // Roles are server-wide, so their names are unique to the run (04 §2.4).
  const plain = { name: `suite_act_plain_${suffix}`, password: `Plain-${suffix}` };
  const other = { name: `suite_act_other_${suffix}`, password: `Other-${suffix}` };

  const open = async (overrides: Partial<ConnectParams> = {}): Promise<PostgresSession> => {
    const session = await db.connect(overrides);
    sessions.push(session);
    return session;
  };
  const as = (role: { name: string; password: string }) => open({ user: role.name, password: role.password });
  const backendId = (session: PostgresSession): string => session.backendId;
  const list = (on: PostgresSession = observer): Promise<ServerProcess[]> => processListPostgres(on);
  const find = async (session: PostgresSession, on?: PostgresSession) =>
    (await list(on)).find((process) => process.id === backendId(session));
  const kill = (on: PostgresSession, target: PostgresSession, mode: KillMode) => {
    const sql = postgresDialectFor(on.server).kill?.({ processId: backendId(target), mode });
    if (sql === undefined) throw new Error('The Postgres dialect has no kill');
    return run(on, sql);
  };

  /** `holder` keeps row 1 locked in an open transaction; `waiter` waits for it, until the test ends one of them. */
  async function blockedPair() {
    const holder = await open();
    const waiter = await open();
    await run(holder, 'BEGIN');
    await run(holder, update('holder'));
    const waiting = run(waiter, update('waiter')).then(
      () => null,
      (error: unknown) => error,
    );
    await eventually(async () => {
      if ((await find(waiter))?.state !== 'waiting') throw new Error('The waiter is not waiting yet');
    });
    return { holder, waiter, waiting };
  }

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-activity');
    observer = await open();
    for (const sql of SETUP_SQL) await run(observer, sql);
    for (const role of [plain, other])
      await run(observer, `CREATE ROLE ${role.name} LOGIN PASSWORD '${role.password}'`);
  }, 60_000);

  afterAll(async () => {
    for (const session of sessions) await session.close().catch(() => undefined);
    for (const role of [plain, other])
      await run(observer, `DROP ROLE IF EXISTS ${role.name}`).catch(() => undefined);
    await db.drop();
  });

  it('shows the blocked session under its blocker, its wait, and its ungranted lock', async () => {
    const { holder, waiter, waiting } = await blockedPair();
    const processes = await list();
    for (const process of processes)
      expect(ServerProcessSchema.safeParse(process).success, process.id).toBe(true);
    expect(processes.find((process) => process.id === backendId(waiter))).toMatchObject({
      state: 'waiting',
      blockedBy: [backendId(holder)],
      query: update('waiter'),
      queryTruncated: false,
      own: false,
      background: false,
    });
    expect(processes.find((process) => process.id === backendId(waiter))?.wait).toMatch(/^Lock: /);
    const held = processes.find((process) => process.id === backendId(holder));
    expect(held).toMatchObject({ state: 'idleInTransaction', blockedBy: [], own: false });
    expect(held?.durationMs).toBeGreaterThanOrEqual(0);
    expect(processes.filter((process) => process.own).map((process) => process.id)).toEqual([
      backendId(observer),
    ]);
    expect(processes.some((process) => process.background)).toBe(true);

    const locks = await locksPostgres(observer);
    for (const lock of locks) expect(ServerLockSchema.safeParse(lock).success).toBe(true);
    expect(locks.some((lock) => lock.processId === backendId(waiter) && !lock.granted)).toBe(true);
    const tableLock = locks.find(
      (lock) => lock.processId === backendId(holder) && lock.relation?.name === 'suite_customers',
    );
    expect(tableLock).toMatchObject({
      lockType: 'relation',
      granted: true,
      relation: { database: db.name, schema: 'public', kind: 'table' },
    });

    await run(holder, 'ROLLBACK');
    expect(await waiting).toBeNull();
  });

  it('cancels only the query, then ends only the session', async () => {
    const { holder, waiter, waiting } = await blockedPair();
    const cancelled = await kill(observer, waiter, 'query');
    expect(cancelled.rows).toEqual([[true]]);
    expect(await waiting).toMatchObject({ code: 'CANCELLED' });
    expect((await run(waiter, 'SELECT 1')).rows).toEqual([[1]]);

    const ended = await kill(observer, holder, 'connection');
    expect(ended.rows).toEqual([[true]]);
    await eventually(async () => {
      if (await find(holder)) throw new Error('The holder is still listed');
    });
    // The row is free again: the server rolled the holder's transaction back.
    expect((await run(waiter, update('waiter'))).result.rowsAffected).toBe(1);
    expect(observer.isAlive()).toBe(true);
  });

  it('ends a session only while it is the one that started when listed (review of #198)', async () => {
    const victim = await open();
    const listed = await find(victim);
    const start = listed?.backendStartedAt ?? null;
    expect(start).toMatch(/Z$/);
    const dialect = postgresDialectFor(observer.server);
    const bound = (backendStartedAt: string) =>
      dialect.kill?.({ processId: backendId(victim), mode: 'connection', backendStartedAt }) ?? '';
    // A start a millisecond off is another session: nothing ends, and the answer is false.
    const other = new Date(Date.parse(start ?? '') + 1).toISOString();
    expect((await run(observer, bound(other))).rows).toEqual([[false]]);
    expect((await run(victim, 'SELECT 1')).rows).toEqual([[1]]);
    expect((await run(observer, bound(start ?? ''))).rows).toEqual([[true]]);
    await eventually(async () => {
      if (await find(victim)) throw new Error('The victim is still listed');
    });
  });

  it('answers false for a pid that is no longer a backend', async () => {
    const gone = await open();
    const pid = backendId(gone);
    await gone.close();
    await eventually(async () => {
      if ((await list()).some((process) => process.id === pid)) throw new Error('Still listed');
    });
    const sql = postgresDialectFor(observer.server).kill?.({ processId: pid, mode: 'query' }) ?? '';
    expect((await run(observer, sql)).rows).toEqual([[false]]);
  });

  it('names the privilege a plain role lacks to end another role’s session', async () => {
    const plainSession = await as(plain);
    const otherSession = await as(other);
    await expect(kill(plainSession, otherSession, 'connection')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: '42501',
      data: { reason: 'missingPrivilege', privilege: 'pg_signal_backend' },
    });
    await expect(kill(plainSession, observer, 'query')).rejects.toMatchObject({
      data: { reason: 'missingPrivilege', privilege: 'superuser' },
    });
    expect(otherSession.isAlive()).toBe(true);
  });

  it("shows a plain role other roles' sessions without their query, and says why", async () => {
    const plainSession = await as(plain);
    expect(await find(observer, plainSession)).toMatchObject({ query: null, own: false });
    expect(await find(plainSession, plainSession)).toMatchObject({ own: true });
    expect((await serverStatusPostgres(plainSession)).limitedBy).toBe('pg_read_all_stats');
  });

  it('summarises the server, and lists its settings and counters', async () => {
    const status = await serverStatusPostgres(observer);
    expect(ServerStatusSchema.safeParse(status).success).toBe(true);
    expect(status).toMatchObject({ limitedBy: null, replica: null });
    expect(status.version).toMatch(/^PostgreSQL \d+/);
    expect(status.connections.current).toBeGreaterThanOrEqual(1);
    expect(status.uptimeSeconds).toBeGreaterThanOrEqual(0);

    const settings = await serverVariablesPostgres(observer, 'variables');
    const workMem = settings.find((setting) => setting.name === 'work_mem');
    expect(workMem?.pendingRestart).toBe(false);
    expect(workMem?.source).toMatch(/\S/);
    const counters = await serverVariablesPostgres(observer, 'status');
    expect(counters.map((counter) => counter.name)).toContain('xact_commit');
  });
});
