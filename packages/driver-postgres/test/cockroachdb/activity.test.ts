import { PROCESS_QUERY_MAX_BYTES } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { Catalog } from '#driver-postgres/introspect/catalog';
import {
  COCKROACH_ACTIVITY_SQL,
  listCockroachSessions,
  cockroachServerVariables,
  type CockroachSessionRow,
} from '#driver-postgres/profiles/cockroachdb/activity';

// CockroachDB's server activity (WP 5.6 plan §2.2, Task 4.3): pg_stat_activity is empty there, so the sessions come
// from crdb_internal.cluster_sessions with their running query from cluster_queries. A process id is the session's
// 32-digit hexadecimal id, which is also the session's backendId.

const ID = '14d2355b9cccbca50000000000000001';

const row = (overrides: Partial<CockroachSessionRow> = {}): CockroachSessionRow => ({
  id: ID,
  user: 'suite',
  database: 'shop',
  client_address: '127.0.0.1:52144',
  application_name: 'TestApp',
  query: 'SELECT pg_sleep(10)',
  in_transaction: true,
  backend_started_at: '2026-10-29T10:00:00.123456+00:00',
  query_started_at: '2026-10-29T10:00:05.5+00:00',
  query_ms: 1234.56,
  own: false,
  ...overrides,
});

function fakeCatalog(rows: unknown[]) {
  const asked: string[] = [];
  const catalog: Catalog = {
    database: 'shop',
    standardStrings: true,
    rows: <T>(sql: string) => {
      asked.push(sql);
      return Promise.resolve(rows as T[]);
    },
  };
  return { catalog, asked };
}

describe('COCKROACH_ACTIVITY_SQL', () => {
  it('names the session and query columns 24.3 already has, and marks the session’s own row by its id', () => {
    const sql = COCKROACH_ACTIVITY_SQL.SESSIONS;
    expect(sql).toContain('FROM crdb_internal.cluster_sessions s');
    expect(sql).toContain('LEFT JOIN crdb_internal.cluster_queries q ON q.session_id = s.session_id');
    expect(sql).toContain("s.session_id = current_setting('session_id') AS own");
    for (const star of ['SELECT *', 's.*', 'q.*']) expect(sql).not.toContain(star);
    for (const column of ['isolation_level', 'num_txn_retries', 'num_txn_auto_retries'])
      expect(sql, column).not.toContain(column);
  });
});

describe('listCockroachSessions', () => {
  it('lists each session once, with its running query', async () => {
    const { catalog, asked } = fakeCatalog([row()]);
    expect(await listCockroachSessions(catalog)).toEqual([
      {
        id: ID,
        user: 'suite',
        database: 'shop',
        clientAddress: '127.0.0.1:52144',
        applicationName: 'TestApp',
        state: 'active',
        query: 'SELECT pg_sleep(10)',
        queryTruncated: false,
        backendStartedAt: '2026-10-29T10:00:00.123Z',
        queryStartedAt: '2026-10-29T10:00:05.500Z',
        durationMs: 1235,
        wait: null,
        blockedBy: [],
        background: false,
        own: false,
      },
    ]);
    expect(asked).toEqual([COCKROACH_ACTIVITY_SQL.SESSIONS]);
  });

  it('tells idle sessions from those idle in a transaction, and marks its own', async () => {
    const idle = { query: null, query_started_at: null, query_ms: null };
    const { catalog } = fakeCatalog([
      row({ ...idle, in_transaction: false, own: true }),
      row({ ...idle, id: ID.replace(/1$/, '2') }),
    ]);
    const [own, open] = await listCockroachSessions(catalog);
    expect(own).toMatchObject({
      state: 'idle',
      own: true,
      query: null,
      durationMs: null,
      queryStartedAt: null,
    });
    expect(open).toMatchObject({ state: 'idleInTransaction', durationMs: null });
  });

  it('cuts a long query to the contract’s limit', async () => {
    const { catalog } = fakeCatalog([row({ query: `SELECT '${'é'.repeat(PROCESS_QUERY_MAX_BYTES)}'` })]);
    const [process] = await listCockroachSessions(catalog);
    expect(new TextEncoder().encode(process?.query ?? '').length).toBeLessThanOrEqual(
      PROCESS_QUERY_MAX_BYTES,
    );
    expect(process?.queryTruncated).toBe(true);
  });

  it('gives no time it can’t read', async () => {
    const { catalog } = fakeCatalog([row({ backend_started_at: 'not a time' })]);
    expect((await listCockroachSessions(catalog))[0]?.backendStartedAt).toBeNull();
  });
});

describe('cockroachServerVariables', () => {
  it('lists the session’s settings from pg_settings, without sources or descriptions', async () => {
    const { catalog, asked } = fakeCatalog([{ name: 'application_name', value: 'TestApp' }]);
    expect(await cockroachServerVariables(catalog, 'variables')).toEqual([
      { name: 'application_name', value: 'TestApp', source: null, pendingRestart: null, description: null },
    ]);
    expect(asked).toEqual([COCKROACH_ACTIVITY_SQL.VARIABLES]);
  });

  it('has no status counters, and asks nothing for them', async () => {
    const { catalog, asked } = fakeCatalog([]);
    expect(await cockroachServerVariables(catalog, 'status')).toEqual([]);
    expect(asked).toEqual([]);
  });
});
