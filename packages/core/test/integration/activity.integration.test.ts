import { ExplainPlanSchema, ServerProcessListSchema, type CellValue } from '@suite/contracts';
import type { DriverSession } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { killProcess, type KillParams } from '#core/activity/kill';
import { listProcesses } from '#core/activity/list';
import type { ActivityDeps } from '#core/activity/methods';
import { planRunning } from '#core/activity/running';
import { listLocks } from '#core/activity/server';
import { silentLogger } from '#core/index';

import { liveDatabase, server } from './live';

// Server activity through the core against real servers (WP 5.10 plan, Task 4.5; needs pnpm test:env:up, so it runs
// in the daily dev run). Two clients outside the runtime: one holds a row lock in an open transaction, the other waits
// for it. The list shows the chain (ACT-1); on a production connection a cancel asks, ending a session asks for the
// typed name, and both work once confirmed (ACT-2); the plan of the waiting UPDATE is planned, never run. Postgres
// now; MySQL and MariaDB join once their driver lists sessions (PR 3).

const SETUP = [
  'CREATE TABLE suite_customers (id serial PRIMARY KEY, email text NOT NULL UNIQUE, name text)',
  "INSERT INTO suite_customers (email, name) VALUES ('ann@example.com', 'Ann'), ('bob@example.com', 'Bob')",
];
const update = (who: string): string => `UPDATE suite_customers SET name = '${who}' WHERE id = 1`;

const signal = (): AbortSignal => new AbortController().signal;

async function exec(session: DriverSession, sql: string): Promise<CellValue[][]> {
  const rows: CellValue[][] = [];
  await session.execute(sql, {
    signal: signal(),
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  });
  return rows;
}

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

describe.each(['pg14', 'pg18'] as const)('server activity on %s', (name) => {
  let live: Awaited<ReturnType<typeof liveDatabase>>;
  let deps: ActivityDeps;
  const clients: DriverSession[] = [];

  /** A client of the server outside the runtime: never one of the connection's own sessions. */
  async function client(): Promise<DriverSession> {
    const runtime = live.internals.connections.ready('db');
    const connector = runtime.connector;
    if (!connector) throw new Error('expected the connection open');
    const session = await runtime.descriptor.connect(await connector.params(live.database), signal());
    clients.push(session);
    return session;
  }

  const list = () => listProcesses(deps, { connectionId: 'db', includeIdle: true }, signal());
  const kill = (params: Omit<KillParams, 'connectionId'>) =>
    killProcess(deps, { connectionId: 'db', ...params }, signal());
  const environment = (tag: 'production' | 'development'): void => {
    const config = live.store.connections.get('db');
    if (!config) throw new Error('expected the connection');
    live.store.connections.save({ ...config, environment: tag, safeMode: 'default' });
  };

  /** `holder` keeps row 1 locked in an open transaction; `waiter` waits for it. */
  async function blockedPair() {
    const holder = await client();
    const waiter = await client();
    await exec(holder, 'BEGIN');
    await exec(holder, update('holder'));
    const waiting = exec(waiter, update('waiter')).then(
      () => null,
      (error: unknown) => error,
    );
    await eventually(async () => {
      const found = (await list()).items.find((process) => process.id === waiter.backendId);
      if (found?.state !== 'waiting') throw new Error('The waiter is not waiting yet');
    });
    return { holder, waiter, waiting };
  }

  beforeAll(async () => {
    live = await liveDatabase(server(name));
    const setup = await client();
    for (const sql of SETUP) await exec(setup, sql);
    const internals = live.internals;
    deps = {
      safety: live.runtime.safety,
      store: live.store,
      logger: silentLogger,
      events: live.events,
      connections: internals.connections,
      protection: internals.protection,
      jobs: {
        list: () => [],
        start: () => {
          throw new Error('The activity tests start no jobs');
        },
        cancel: () => undefined,
      },
    };
  });
  afterAll(async () => {
    for (const session of clients) await session.close().catch(() => undefined);
    await live.cleanup();
  });

  it('lists the blocked session under its blocker, marks its own, and shows the waiting lock (ACT-1)', async () => {
    const { holder, waiter, waiting } = await blockedPair();
    const listed = await list();
    expect(ServerProcessListSchema.safeParse(listed).success).toBe(true);
    expect(listed.items.find((process) => process.id === waiter.backendId)).toMatchObject({
      state: 'waiting',
      blockedBy: [holder.backendId],
      own: false,
    });
    expect(listed.items.find((process) => process.id === holder.backendId)?.state).toBe('idleInTransaction');
    const meta = await live.internals.connections.session('db', 'meta');
    expect(listed.items.find((process) => process.id === meta.driver.backendId)?.own).toBe(true);

    const locks = await listLocks(deps, { connectionId: 'db' }, signal());
    expect(locks.items.some((lock) => lock.processId === waiter.backendId && !lock.granted)).toBe(true);
    expect(
      locks.items.find(
        (lock) => lock.processId === holder.backendId && lock.relation?.name === 'suite_customers',
      )?.relation?.connectionId,
    ).toBe('db');

    await exec(holder, 'ROLLBACK');
    expect(await waiting).toBeNull();
  });

  it('plans the waiting UPDATE without running it', async () => {
    const { holder, waiter, waiting } = await blockedPair();
    const { plan } = await planRunning(
      deps,
      { connectionId: 'db', processId: waiter.backendId ?? '' },
      signal(),
    );
    expect(ExplainPlanSchema.parse(plan)).toMatchObject({ engine: 'postgres', analyzed: false });
    await exec(holder, 'ROLLBACK');
    await waiting;
    expect(await exec(holder, 'SELECT name FROM suite_customers WHERE id = 1')).toEqual([['waiter']]);
  });

  it('on production, cancels the query and ends the session once confirmed (ACT-2)', async () => {
    environment('production');
    try {
      const { holder, waiter, waiting } = await blockedPair();
      await list();
      const cancel = { processId: waiter.backendId ?? '', mode: 'query' as const };
      const askedCancel = await kill(cancel);
      if (askedCancel.status !== 'needsConfirmation') throw new Error('expected a confirmation');
      expect(askedCancel).toMatchObject({ requireTypedName: false, process: { id: waiter.backendId } });
      await expect(kill({ ...cancel, confirmationToken: askedCancel.token })).resolves.toEqual({
        status: 'done',
      });
      expect(await waiting).toMatchObject({ code: 'CANCELLED' });
      expect(waiter.isAlive()).toBe(true);

      const end = { processId: holder.backendId ?? '', mode: 'connection' as const };
      const askedEnd = await kill(end);
      if (askedEnd.status !== 'needsConfirmation') throw new Error('expected a confirmation');
      expect(askedEnd.requireTypedName).toBe(true);
      await expect(kill({ ...end, confirmationToken: askedEnd.token })).resolves.toEqual({ status: 'done' });
      await eventually(async () => {
        if ((await list()).items.some((process) => process.id === holder.backendId))
          throw new Error('The holder is still listed');
      });
      expect(
        live.events
          .of('console.entry')
          .filter((entry) => (entry.payload as { origin: string }).origin === 'admin'),
      ).toHaveLength(2);
    } finally {
      environment('development');
    }
  });

  it('refuses a session it never listed, and a kill on a read-only connection', async () => {
    const stranger = await client();
    await expect(kill({ processId: stranger.backendId ?? '', mode: 'connection' })).rejects.toMatchObject({
      data: { reason: 'notListed' },
    });
    const config = live.store.connections.get('db');
    if (!config) throw new Error('expected the connection');
    live.store.connections.save({ ...config, safeMode: 'readOnly' });
    try {
      await list();
      await expect(kill({ processId: stranger.backendId ?? '', mode: 'query' })).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
      expect(stranger.isAlive()).toBe(true);
    } finally {
      live.store.connections.save(config);
    }
  });
});
