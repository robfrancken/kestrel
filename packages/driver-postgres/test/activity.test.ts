import {
  PROCESS_QUERY_MAX_BYTES,
  ServerLockSchema,
  ServerProcessSchema,
  ServerStatusSchema,
} from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import {
  locksPostgres,
  processListPostgres,
  serverStatusPostgres,
  serverVariablesPostgres,
} from '../src/activity';
import { listLocks, toServerLock, type PgLockRow } from '../src/activity/locks';
import { listProcesses, toServerProcess, type PgActivityRow } from '../src/activity/processes';
import { serverStatus, toServerStatus, type PgStatusRow } from '../src/activity/status';
import { serverVariables } from '../src/activity/variables';
import { postgresDescriptor, postgresInfo } from '../src/descriptor';
import { reportingCatalog, type Catalog } from '../src/introspect/catalog';
import { postgresProfile } from '../src/profiles/postgres';

// Server activity on Postgres (WP 5.10 plan §2.2, Task 2.1): pg_stat_activity, pg_locks, the status summary and
// pg_settings, each one catalog statement mapped to the contract's shapes.

const row = (overrides: Partial<PgActivityRow> = {}): PgActivityRow => ({
  id: '4101',
  user: 'shop_app',
  database: 'shop',
  client_address: '10.0.4.17',
  application_name: 'checkout',
  state: 'active',
  wait_event_type: null,
  wait_event: null,
  backend_type: 'client backend',
  query: 'SELECT 1',
  query_bytes: 8,
  track_size: 1024,
  backend_started_at: '2026-10-22T10:00:00.000Z',
  query_started_at: '2026-10-22T10:01:00.000Z',
  state_ms: 1234.6,
  blocked_by: [],
  own: false,
  ...overrides,
});

/** A catalog that answers each statement with `answer(sql)` and records what it was sent. */
function fakeCatalog(answer: (sql: string) => unknown[] = () => []) {
  const sent: string[] = [];
  const catalog: Catalog = {
    database: 'shop',
    standardStrings: true,
    rows: <T>(sql: string) => {
      sent.push(sql);
      return Promise.resolve(answer(sql) as T[]);
    },
  };
  return { catalog, sent };
}

describe('toServerProcess', () => {
  it('maps states', () => {
    expect(toServerProcess(row({ state: 'active' })).state).toBe('active');
    expect(
      toServerProcess(row({ state: 'active', wait_event_type: 'Lock', wait_event: 'transactionid' })),
    ).toMatchObject({ state: 'waiting', wait: 'Lock: transactionid' });
    expect(
      toServerProcess(row({ state: 'active', wait_event_type: 'IO', wait_event: 'DataFileRead' })),
    ).toMatchObject({ state: 'active', wait: 'IO: DataFileRead' });
    expect(toServerProcess(row({ state: 'idle' })).state).toBe('idle');
    expect(toServerProcess(row({ state: 'idle in transaction' })).state).toBe('idleInTransaction');
    expect(toServerProcess(row({ state: 'idle in transaction (aborted)' })).state).toBe('idleInTransaction');
    expect(toServerProcess(row({ state: 'fastpath function call' })).state).toBe('other');
    expect(toServerProcess(row({ state: null })).state).toBe('other');
  });

  it('marks server workers as background', () => {
    expect(toServerProcess(row({ backend_type: 'autovacuum worker', state: null })).background).toBe(true);
    expect(toServerProcess(row({ backend_type: 'parallel worker' })).background).toBe(true);
    expect(toServerProcess(row()).background).toBe(false);
    // Another role's session, whose details the account may not read.
    expect(toServerProcess(row({ backend_type: null, state: null })).background).toBe(false);
  });

  it('cuts query text and marks what the server cut', () => {
    const long = 'é'.repeat(20_000);
    const cut = toServerProcess(row({ query: long, query_bytes: 40_000, track_size: 1_048_576 }));
    expect(new TextEncoder().encode(cut.query ?? '').length).toBeLessThanOrEqual(PROCESS_QUERY_MAX_BYTES);
    expect(cut.query).toBe('é'.repeat(PROCESS_QUERY_MAX_BYTES / 2));
    expect(cut.queryTruncated).toBe(true);
    // The server keeps track_activity_query_size - 1 bytes of a longer statement.
    const atLimit = toServerProcess(row({ query: 'x'.repeat(1023), query_bytes: 1023, track_size: 1024 }));
    expect(atLimit.queryTruncated).toBe(true);
    expect(toServerProcess(row({ query: 'x'.repeat(1022), query_bytes: 1022 })).queryTruncated).toBe(false);
  });

  it("hides another role's query that the account can't read", () => {
    expect(toServerProcess(row({ query: '<insufficient privilege>', query_bytes: 24 }))).toMatchObject({
      query: null,
      queryTruncated: false,
    });
  });

  it('counts the time in the current state only while active, waiting or in a transaction', () => {
    expect(toServerProcess(row({ state: 'active', state_ms: 1234.6 })).durationMs).toBe(1235);
    expect(toServerProcess(row({ state: 'idle in transaction', state_ms: 95_000 })).durationMs).toBe(95_000);
    expect(toServerProcess(row({ state: 'idle', state_ms: 5000 })).durationMs).toBeNull();
    expect(toServerProcess(row({ state: null, state_ms: 5000 })).durationMs).toBeNull();
    // A clock a little behind the backend's never makes a negative duration.
    expect(toServerProcess(row({ state: 'active', state_ms: -3 })).durationMs).toBe(0);
  });

  it('keeps what the contract asks for, valid against its schema', () => {
    const process = toServerProcess(
      row({ blocked_by: ['4100'], own: true, application_name: null, client_address: null }),
    );
    expect(process).toMatchObject({
      id: '4101',
      user: 'shop_app',
      database: 'shop',
      clientAddress: null,
      applicationName: null,
      backendStartedAt: '2026-10-22T10:00:00.000Z',
      queryStartedAt: '2026-10-22T10:01:00.000Z',
      blockedBy: ['4100'],
      own: true,
    });
    expect(ServerProcessSchema.safeParse(process).success).toBe(true);
  });
});

describe('listProcesses', () => {
  it('sends one statement, asking pg_blocking_pids only of lock waiters', async () => {
    const { catalog, sent } = fakeCatalog(() => [row(), row({ id: '4102', own: true })]);
    const processes = await listProcesses(catalog);
    expect(processes.map((p) => p.id)).toEqual(['4101', '4102']);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/pg_stat_activity/);
    expect(sent[0]).toMatch(/WHEN a\.wait_event_type = 'Lock' THEN pg_blocking_pids\(a\.pid\)/);
    expect(sent[0]).toMatch(/pg_backend_pid\(\)/);
  });
});

describe('toServerLock', () => {
  const lock = (overrides: Partial<PgLockRow> = {}): PgLockRow => ({
    process_id: '4102',
    lock_type: 'relation',
    mode: 'RowExclusiveLock',
    granted: true,
    schema: 'public',
    relation_name: 'orders',
    relkind: 'r',
    is_partition: false,
    ...overrides,
  });

  it('names a relation of the session database', () => {
    expect(toServerLock(lock(), 'shop')).toEqual({
      processId: '4102',
      lockType: 'relation',
      mode: 'RowExclusiveLock',
      granted: true,
      relation: { connectionId: '', database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
    });
  });

  it('names a relation only in the session database', () => {
    expect(
      toServerLock(lock({ schema: null, relation_name: null, relkind: null }), 'shop').relation,
    ).toBeNull();
    expect(
      toServerLock(lock({ lock_type: 'transactionid', relation_name: null }), 'shop').relation,
    ).toBeNull();
  });

  it('keeps a lock on a kind the explorer has no name for, without its relation', () => {
    const toast = toServerLock(lock({ relkind: 't', relation_name: 'pg_toast_1' }), 'shop');
    expect(toast.relation).toBeNull();
    expect(ServerLockSchema.safeParse(toast).success).toBe(true);
  });
});

describe('listLocks', () => {
  it('leaves out prepared transactions, which hold locks without a session', async () => {
    const { catalog, sent } = fakeCatalog(() => []);
    await listLocks(catalog);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/pg_locks/);
    expect(sent[0]).toMatch(/l\.pid IS NOT NULL/);
  });
});

describe('toServerStatus', () => {
  const status = (overrides: Partial<PgStatusRow> = {}): PgStatusRow => ({
    version: '18.0 (Debian 18.0-1.pgdg120+1)',
    uptime_seconds: 3600,
    current: 7,
    max: 100,
    in_recovery: false,
    lag_seconds: null,
    standbys: 0,
    ssl: true,
    extensions: ['pg_stat_statements'],
    limited: false,
    ...overrides,
  });

  it('summarises the server', () => {
    const summary = toServerStatus(status());
    expect(summary).toEqual({
      version: 'PostgreSQL 18.0 (Debian 18.0-1.pgdg120+1)',
      uptimeSeconds: 3600,
      connections: { current: 7, max: 100 },
      replica: null,
      ssl: true,
      features: ['pg_stat_statements'],
      limitedBy: null,
    });
    expect(ServerStatusSchema.safeParse(summary).success).toBe(true);
  });

  it('tells a primary with standbys from a replica, and its lag', () => {
    expect(toServerStatus(status({ standbys: 2 })).replica).toEqual({ role: 'primary', lagSeconds: null });
    expect(toServerStatus(status({ in_recovery: true, lag_seconds: 1.25 })).replica).toEqual({
      role: 'replica',
      lagSeconds: 1.25,
    });
    // A replica that has replayed nothing yet has no lag to show.
    expect(toServerStatus(status({ in_recovery: true, lag_seconds: null })).replica).toEqual({
      role: 'replica',
      lagSeconds: null,
    });
    expect(toServerStatus(status({ in_recovery: true, lag_seconds: -0.5 })).replica?.lagSeconds).toBe(0);
  });

  it('names pg_read_all_stats when the account sees other roles only in part (K1)', () => {
    expect(toServerStatus(status({ limited: true })).limitedBy).toBe('pg_read_all_stats');
  });

  it('answers in one statement', async () => {
    const { catalog, sent } = fakeCatalog(() => [status()]);
    expect((await serverStatus(catalog)).version).toMatch(/^PostgreSQL 18/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/pg_read_all_stats/);
  });
});

describe('serverVariables', () => {
  it('reads settings with their source and pending restart', async () => {
    const { catalog, sent } = fakeCatalog(() => [
      {
        name: 'work_mem',
        value: '4MB',
        source: 'default',
        pending_restart: false,
        description: 'Sets the maximum memory to be used for query workspaces.',
      },
    ]);
    expect(await serverVariables(catalog, 'variables')).toEqual([
      {
        name: 'work_mem',
        value: '4MB',
        source: 'default',
        pendingRestart: false,
        description: 'Sets the maximum memory to be used for query workspaces.',
      },
    ]);
    expect(sent[0]).toMatch(/pg_settings/);
  });

  it("reads the database's counters as status, with no source", async () => {
    const { catalog, sent } = fakeCatalog(() => [{ name: 'xact_commit', value: '42' }]);
    expect(await serverVariables(catalog, 'status')).toEqual([
      { name: 'xact_commit', value: '42', source: null, pendingRestart: null, description: null },
    ]);
    expect(sent[0]).toMatch(/pg_stat_database/);
  });
});

describe('the descriptor', () => {
  it('declares the activity features it has methods for', () => {
    expect(postgresInfo.capabilities.features).toEqual(
      expect.arrayContaining(['processList', 'locks', 'serverStatus', 'serverVariables', 'killProcess']),
    );
    // The descriptor dispatches to the session's profile (CockroachDB's too, WP 5.6); Postgres's are these.
    expect(postgresProfile.admin).toMatchObject({
      processList: processListPostgres,
      locks: locksPostgres,
      serverStatus: serverStatusPostgres,
      serverVariables: serverVariablesPostgres,
    });
    for (const method of ['processList', 'locks', 'serverStatus', 'serverVariables'] as const)
      expect(typeof postgresDescriptor[method], method).toBe('function');
  });
});

describe('reportingCatalog', () => {
  it('reports each statement as written, with its row count', async () => {
    const { catalog } = fakeCatalog(() => [{}, {}]);
    const reported: IntrospectionStatement[] = [];
    await reportingCatalog(catalog, { onStatement: (s) => reported.push(s) }).rows('SELECT 2');
    expect(reported).toMatchObject([{ sql: 'SELECT 2', status: 'ok', rowCount: 2 }]);
  });
});
