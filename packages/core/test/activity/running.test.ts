import type { ConnectionConfig, ObjectRef, ServerProcess } from '@suite/contracts';
import { fakeSql, type DriverDescriptor, type FakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { planRunning } from '#core/activity/running';
import { answering, serverProcess, setupActivity, withProcesses } from './support';

// explain.running (WP 5.10 plan §2.8, Task 4.4): the plan of the statement another session runs, never run: one whole
// statement only, gated as the app's own read, on a short-lived session of that session's database.

const signal = (): AbortSignal => new AbortController().signal;

const ITEMS: ObjectRef = {
  connectionId: 'conn-1',
  database: 'postgres',
  schema: 'public',
  name: 'items',
  kind: 'table',
};

/** A connection whose server lists one other session, `make` given an INSERT into `items` in the fake's SQL. */
async function setup(
  make: (insert: string) => ServerProcess = (insert) => serverProcess('777', { query: insert }),
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    members?: (fake: FakeDriver) => Partial<DriverDescriptor>;
  } = {},
) {
  let other: ServerProcess | null = null;
  const t = await setupActivity({
    ...(options.config ? { config: options.config } : {}),
    descriptor: (fake) => ({
      ...withProcesses(() => (other ? [other] : []))(fake),
      ...options.members?.(fake),
    }),
  });
  await t.runToEnd(fakeSql.generate({ schema: 'public', name: 'items' }, 3));
  const meta = await t.internals.connections.session('conn-1', 'meta');
  const structure = await meta.introspect('items', (i) => i.table(ITEMS));
  const [insert = ''] = await t.internals.connections
    .ready('conn-1')
    .dialect()
    .rowChanges({
      ref: ITEMS,
      structure,
      keyColumns: structure.primaryKey ?? [],
      changes: [{ op: 'insert', values: { label: 'from elsewhere' } }],
      returning: false,
    });
  other = make(insert);
  const plan = (processId = '777') => planRunning(t.deps, { connectionId: 'conn-1', processId }, signal());
  return { ...t, plan };
}

const rows = (t: Awaited<ReturnType<typeof setup>>): number =>
  t.fake.server.rows('postgres', 'public', 'items')?.length ?? -1;

describe('explain.running', () => {
  it('plans the statement another session runs, without running it', async () => {
    const t = await setup();
    const { plan } = await t.plan();
    expect(plan.analyzed).toBe(false);
    expect(rows(t)).toBe(3);
  });

  it('plans on a session of its own, closed afterwards', async () => {
    const t = await setup();
    const before = t.fake.server.openSessions();
    await t.plan();
    expect(t.fake.server.openSessions()).toBe(before);
  });

  it('never asks, even at confirmAll', async () => {
    const t = await setup();
    t.configure({ safeMode: 'confirmAll' });
    await expect(t.plan()).resolves.toMatchObject({ plan: { analyzed: false } });
  });

  it('refuses text the server cut, and more than one statement', async () => {
    for (const make of [
      (insert: string) => serverProcess('777', { query: insert, queryTruncated: true }),
      () => serverProcess('777', { query: 'SELECT 1; SELECT 2' }),
    ]) {
      const t = await setup(make);
      await expect(t.plan()).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'oneStatement' },
      });
    }
  });

  it('says when the session runs nothing', async () => {
    const t = await setup(() => serverProcess('777', { query: null }));
    await expect(t.plan()).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'nothingRunning' },
    });
  });

  it('says when the session has ended', async () => {
    const t = await setup();
    await expect(t.plan('778')).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'processGone' } });
  });

  it('plans in a read-only session where the engine has one, closed afterwards (review of #198)', async () => {
    // The fake, introduced as Postgres: its sessions take Postgres's read-only statement themselves.
    const readOnly = 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY';
    const t = await setup(undefined, {
      config: { engine: 'postgres' },
      members: (fake) => ({
        ...answering((sql) =>
          sql === readOnly
            ? Promise.resolve({ returnedRows: false, rowsAffected: null, command: 'SET', lastInsertId: null })
            : null,
        )(fake),
        info: { ...fake.descriptor.info, engine: 'postgres' },
      }),
    });
    const before = t.fake.server.openSessions();
    await expect(t.plan()).resolves.toMatchObject({ plan: { analyzed: false } });
    const planning = t
      .consoleEntries()
      .filter((entry) => entry.sessionKey.startsWith('job:explain-running:'));
    expect(planning[0]?.sql).toBe(readOnly);
    expect(planning.length).toBeGreaterThan(1);
    expect(t.fake.server.openSessions()).toBe(before);
  });
});
