import { randomBytes } from 'node:crypto';

import {
  ServerLockSchema,
  ServerProcessSchema,
  ServerStatusSchema,
  type CellValue,
  type KillMode,
  type ServerProcess,
} from '@suite/contracts';
import type { ConnectParams, ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { locksMysql, processListMysql, serverStatusMysql, serverVariablesMysql } from '../src/activity';
import { connectMysql, type MysqlSession } from '../src/connect';
import { mariadbDescriptor, mysqlDescriptor } from '../src/descriptor';
import { asRoot, params, SERVERS, type TestServer } from './servers';

// Server activity against the Docker servers (WP 5.10 plan, Tasks 3.1 and 3.2; needs pnpm test:env:up, so it runs in
// the daily dev run): MySQL 8.0, 8.4 and 9, MariaDB 10.11 and 11.8. One session holds a row lock in an open
// transaction and another waits for it: the list shows the chain and the locks (ACT-1), a cancel stops only the
// waiter's statement, and ending the holder frees the row (ACT-2). An account without PROCESS sees only its own
// threads and can't end another account's. The conformance `activity` group covers the rest.

const options = (rows: CellValue[][] = []): ExecuteOptions => ({
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: (batch) => {
    rows.push(...batch);
    return Promise.resolve();
  },
});

const run = (session: MysqlSession, sql: string) => session.execute(sql, options());

const update = (who: string): string => `UPDATE suite_customers SET name = '${who}' WHERE id = 1`;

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

describe.each(SERVERS)('server activity on $label', (server: TestServer) => {
  const descriptor = server.flavor === 'mariadb' ? mariadbDescriptor : mysqlDescriptor;
  const suffix = randomBytes(3).toString('hex');
  const database = `suite_act_${suffix}`;
  // Accounts are server-wide, so their names are unique to the run (04 §2.4).
  const plain = { name: `suite_act_plain_${suffix}`, password: `Plain-${suffix}` };
  const sessions: MysqlSession[] = [];
  let observer: MysqlSession;

  const open = async (overrides: Partial<ConnectParams> = {}): Promise<MysqlSession> => {
    const session = await connectMysql(
      params(server, { database, ...overrides }),
      new AbortController().signal,
      server.flavor,
    );
    sessions.push(session);
    return session;
  };
  const asPlain = () =>
    open({ user: plain.name, password: plain.password, options: { allowPublicKeyRetrieval: 'true' } });
  const id = (session: MysqlSession): string => session.backendId ?? '';
  const list = (on: MysqlSession = observer): Promise<ServerProcess[]> => processListMysql(on);
  const find = async (session: MysqlSession, on?: MysqlSession) =>
    (await list(on)).find((process) => process.id === id(session));
  const kill = (on: MysqlSession, target: MysqlSession, mode: KillMode) => {
    const sql = descriptor.createDialect(on.server).kill?.({ processId: id(target), mode });
    if (sql === undefined) throw new Error('The MySQL dialect has no kill');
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
    await asRoot(server, [
      `CREATE DATABASE \`${database}\``,
      `CREATE TABLE \`${database}\`.suite_customers (id INT PRIMARY KEY, name VARCHAR(50)) ENGINE = InnoDB`,
      `INSERT INTO \`${database}\`.suite_customers VALUES (1, 'first'), (2, 'second')`,
      `CREATE USER '${plain.name}'@'%' IDENTIFIED BY '${plain.password}'`,
      `GRANT SELECT, UPDATE ON \`${database}\`.* TO '${plain.name}'@'%'`,
    ]);
    observer = await open();
  }, 60_000);

  afterAll(async () => {
    for (const session of sessions) await session.close().catch(() => undefined);
    await asRoot(server, [
      `DROP USER IF EXISTS '${plain.name}'@'%'`,
      `DROP DATABASE IF EXISTS \`${database}\``,
    ]).catch(() => undefined);
  });

  it('shows the waiting session blocked by the holder, the holder in its transaction, and the locks', async () => {
    const { holder, waiter, waiting } = await blockedPair();
    const processes = await list();
    for (const process of processes)
      expect(ServerProcessSchema.safeParse(process).success, process.id).toBe(true);
    expect(processes.find((process) => process.id === id(waiter))).toMatchObject({
      state: 'waiting',
      blockedBy: [id(holder)],
      query: update('waiter'),
      queryTruncated: false,
      own: false,
      background: false,
      database,
    });
    const held = processes.find((process) => process.id === id(holder));
    expect(held).toMatchObject({ state: 'idleInTransaction', blockedBy: [], own: false });
    expect(held?.durationMs).toBeGreaterThanOrEqual(0);
    expect(processes.filter((process) => process.own).map((process) => process.id)).toEqual([id(observer)]);

    const locks = await locksMysql(observer);
    for (const lock of locks) expect(ServerLockSchema.safeParse(lock).success).toBe(true);
    expect(locks).toContainEqual(
      expect.objectContaining({
        processId: id(waiter),
        granted: false,
        relation: expect.objectContaining({
          database,
          name: 'suite_customers',
          kind: 'table',
        }) as unknown,
      }),
    );
    expect(locks).toContainEqual(expect.objectContaining({ processId: id(holder), granted: true }));

    await run(holder, 'ROLLBACK');
    expect(await waiting).toBeNull();
  });

  it('cancels only the waiting query, and the waiter stays usable', async () => {
    const { holder, waiter, waiting } = await blockedPair();
    await kill(observer, waiter, 'query');
    expect(await waiting).toMatchObject({ code: 'CANCELLED' });
    expect(waiter.isAlive()).toBe(true);
    await run(waiter, 'SELECT 1');
    expect((await find(holder))?.state).toBe('idleInTransaction');
    await run(holder, 'ROLLBACK');
  });

  it('ends the holding session, which rolls its transaction back and frees the row', async () => {
    const { holder, waiting } = await blockedPair();
    await kill(observer, holder, 'connection');
    expect(await waiting).toBeNull();
    await eventually(async () => {
      if (await find(holder)) throw new Error('The holder is still listed');
    });
    const rows: CellValue[][] = [];
    await observer.execute('SELECT name FROM suite_customers WHERE id = 1', options(rows));
    expect(rows).toEqual([['waiter']]);
  });

  it('reports a thread that has ended as gone', async () => {
    const gone = await open();
    const sql =
      descriptor.createDialect(observer.server).kill?.({ processId: id(gone), mode: 'query' }) ?? '';
    await gone.close();
    await eventually(async () => {
      if (await find(gone)) throw new Error('The closed session is still listed');
    });
    await expect(run(observer, sql)).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'processGone' },
    });
  });

  it('shows an account without PROCESS only its own threads, and says so', async () => {
    const account = await asPlain();
    const seen = await list(account);
    expect(seen.map((process) => process.id)).toContain(id(account));
    expect(seen.every((process) => process.user === plain.name)).toBe(true);
    expect((await serverStatusMysql(account)).limitedBy).toBe('PROCESS');
    expect((await serverStatusMysql(observer)).limitedBy).toBeNull();
  });

  it("names the privilege an account lacks to end another account's thread", async () => {
    const account = await asPlain();
    const victim = await open();
    await expect(kill(account, victim, 'connection')).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: {
        reason: 'missingPrivilege',
        privilege: server.flavor === 'mariadb' ? 'CONNECTION ADMIN' : 'CONNECTION_ADMIN',
      },
    });
    expect(victim.isAlive()).toBe(true);
  });

  it('summarises the server and lists its variables and status counters', async () => {
    const status = await serverStatusMysql(observer);
    expect(ServerStatusSchema.safeParse(status).success).toBe(true);
    expect(status.version).toMatch(server.flavor === 'mariadb' ? /^MariaDB \d/ : /^MySQL \d/);
    expect(status.connections.current).toBeGreaterThanOrEqual(1);
    expect(status.connections.max).toBeGreaterThan(0);
    expect(status.uptimeSeconds).toBeGreaterThan(0);
    const variables = await serverVariablesMysql(observer, 'variables');
    expect(variables.find((variable) => variable.name === 'max_connections')?.value).toBe(
      String(status.connections.max),
    );
    if (server.flavor === 'mysql')
      expect(variables.find((variable) => variable.name === 'max_connections')?.source).toMatch(/\S/);
    const counters = await serverVariablesMysql(observer, 'status');
    expect(counters.map((counter) => counter.name)).toContain('Uptime');
  });
});
