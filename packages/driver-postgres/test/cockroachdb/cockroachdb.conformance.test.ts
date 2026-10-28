import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { COCKROACH_SERVER, testCredentials, testDatabaseName } from '@suite/test-env';
import type { ExecuteOptions } from '@suite/driver-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectPostgres } from '#driver-postgres/connect';
import type { PostgresSession } from '#driver-postgres/session';
import { cockroachCa, cockroachdbFixture, cockroachParams } from './conformance.fixture';

// The shared driver conformance suite (spec 02 §7.6, WP 5.6 plan §2.7) on the CockroachDB node (pnpm test:env:up).
// Groups CockroachDB doesn't declare a feature for (locks, server status, principals) skip as not supported. Runs in
// the dev run only: a feature branch never starts the test environment.

const env = {
  label: 'cockroachdb',
  host: COCKROACH_SERVER.host,
  port: COCKROACH_SERVER.port,
  user: COCKROACH_SERVER.user,
  password: testCredentials().pgPassword,
  tempDir: null,
};

runConformanceSuite(cockroachdbFixture, {
  env,
  databaseName: testDatabaseName('conformance_cockroachdb'),
  skipCases: {
    'errors.unknownDatabase':
      'CockroachDB accepts a connection to a database that doesn’t exist, and errors only when a name resolves',
  },
  introspectionStatements: true,
  socketFactory: true,
  splitStatements: (sql) => splitStatements(sql, 'cockroachdb').map((s) => s.text),
  notice: { sql: `SELECT crdb_internal.notice('hi')`, message: 'hi' },
  setTimeZoneSql: (zone) => `SET TIME ZONE '${zone}'`,
});

describe('connecting to CockroachDB', () => {
  const signal = () => new AbortController().signal;

  it('verifies the node with its own CA at 127.0.0.1 (verify-full, Q7)', async () => {
    const params = cockroachParams(env, 'defaultdb', {
      ssl: { mode: 'verify-full', ca: cockroachCa(), cert: null, key: null, servername: null },
    });
    const session = await connectPostgres(params, signal(), 'cockroachdb');
    try {
      expect(session.profile.id).toBe('cockroachdb');
      expect(session.server.flavor).toBe('cockroachdb');
      expect(session.server.version).toMatch(/^CockroachDB/);
      expect(session.backendId).toMatch(/^[0-9a-f]{32}$/);
    } finally {
      await session.close();
    }
  });

  it('refuses the node with verify-full and no CA it trusts', async () => {
    const params = cockroachParams(env, 'defaultdb', {
      ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: null },
    });
    await expect(connectPostgres(params, signal(), 'cockroachdb')).rejects.toMatchObject({
      code: 'TLS_ERROR',
    });
  });

  it('gives a PostgreSQL connection that reaches CockroachDB the CockroachDB profile', async () => {
    const session = await connectPostgres(cockroachParams(env, 'defaultdb'), signal(), 'postgres');
    try {
      expect(session.profile.id).toBe('cockroachdb');
      expect(session.server.flavor).toBe('cockroachdb');
    } finally {
      await session.close();
    }
  });
});

// The core switches an open CockroachDB session's read-only mode with Postgres's statements (readOnlyStatements, WP 5.6
// plan §2.11); this proves CockroachDB enforces them (review of #445).
describe('switching an open CockroachDB session to read-only', () => {
  const signal = () => new AbortController().signal;
  const database = testDatabaseName('crdb_read_only');
  const discard: ExecuteOptions = {
    signal: signal(),
    batchSize: 100,
    onColumns: () => undefined,
    onRows: () => Promise.resolve(),
  };
  let admin: PostgresSession;
  let session: PostgresSession;

  beforeAll(async () => {
    admin = await connectPostgres(cockroachParams(env, 'defaultdb'), signal(), 'cockroachdb');
    await admin.execute(`CREATE DATABASE "${database}"`, discard);
    session = await connectPostgres(cockroachParams(env, database), signal(), 'cockroachdb');
    await session.execute('CREATE TABLE suite_ro (id INT8 PRIMARY KEY)', discard);
  });
  afterAll(async () => {
    await session?.close();
    await admin?.execute(`DROP DATABASE IF EXISTS "${database}" CASCADE`, discard);
    await admin?.close();
  });

  it('refuses a write after READ ONLY, and takes one again after READ WRITE', async () => {
    await session.execute('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY', discard);
    await expect(session.execute('INSERT INTO suite_ro VALUES (1)', discard)).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await session.execute('SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', discard);
    await expect(session.execute('INSERT INTO suite_ro VALUES (2)', discard)).resolves.toBeDefined();
  });
});
