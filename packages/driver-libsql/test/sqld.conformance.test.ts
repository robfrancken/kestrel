import { runConformanceSuite } from '@suite/driver-api/conformance';
import { splitStatements } from '@suite/sql-tools';
import { LIBSQL_SERVER, libsqlToken, testDatabaseName } from '@suite/test-env';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { libsqlDescriptor } from '../src';
import { createLibsqlFixture } from './conformance.fixture';

// The shared driver conformance suite (spec 02 §7.6, WP 5.7 plan §2.15) against the test environment's libSQL server:
// libsql-server v0.24.32 with namespaces and JWT auth, Hrana 2 over plain HTTP on this computer. Each run makes its
// namespaces through the admin API and signs its tokens with the environment's key (`pnpm test:env:up` makes both).
// The run without Docker is fake.conformance.test.ts.

const SERVER = `${LIBSQL_SERVER.host}:${LIBSQL_SERVER.port}`;
const ADMIN = `http://${LIBSQL_SERVER.host}:${LIBSQL_SERVER.adminPort}/v1/namespaces`;
const TOKEN = libsqlToken();

async function admin(method: 'POST' | 'DELETE', path: string): Promise<void> {
  const response = await fetch(`${ADMIN}/${path}`, {
    method,
    ...(method === 'POST' ? { headers: { 'content-type': 'application/json' }, body: '{}' } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
}

const createNamespace = (name: string) => admin('POST', `${encodeURIComponent(name)}/create`);
const dropNamespace = (name: string) => admin('DELETE', encodeURIComponent(name));

const params = {
  host: LIBSQL_SERVER.host,
  port: LIBSQL_SERVER.port,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  password: TOKEN,
  // A plain fetch: the requests go to this computer only, and the fetch group tells the driver's own apart.
  fetch: (url: string, init: RequestInit) => fetch(url, init),
} as const;

runConformanceSuite(
  createLibsqlFixture({
    params,
    createNamespace,
    dropNamespace,
    // Long work with a one-row result: about 20 million rows a second.
    sleepSql: (seconds) =>
      `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n LIMIT ${seconds * 20_000_000}) ` +
      'SELECT count(*) FROM n',
  }),
  {
    env: {
      label: 'sqld 0.24',
      host: LIBSQL_SERVER.host,
      port: LIBSQL_SERVER.port,
      user: null,
      password: TOKEN,
      tempDir: null,
    },
    databaseName: testDatabaseName('conformance_libsql'),
    introspectionStatements: true,
    fetch: true,
    splitStatements: (sql) => splitStatements(sql, 'sqlite').map((statement) => statement.text),
    skip: {
      notices: 'SQLite raises no notices',
      timestamps: 'SQLite has no session time zone',
    },
  },
);

// A read-only token (`{"a":"ro"}`) is the server's own layer under a session that isn't read-only (plan §2.11).
describe(`a read-only token on ${SERVER}`, () => {
  const namespace = testDatabaseName('libsql_ro');
  beforeAll(() => createNamespace(namespace));
  afterAll(() => dropNamespace(namespace));

  it('reads, and has its writes refused with READ_ONLY_VIOLATION', async () => {
    const session = await libsqlDescriptor.connect(
      {
        ...params,
        password: libsqlToken({ readOnly: true }),
        socketPath: null,
        user: null,
        database: namespace,
        file: null,
        options: {},
        readOnly: false,
        applicationName: 'suite-conformance',
        connectTimeoutMs: 10_000,
        statementTimeoutMs: null,
      },
      AbortSignal.timeout(15_000),
    );
    try {
      const run = (sql: string) =>
        session.execute(sql, {
          signal: AbortSignal.timeout(15_000),
          batchSize: 100,
          onColumns: () => {},
          onRows: () => Promise.resolve(),
        });
      await expect(run('SELECT 1')).resolves.toMatchObject({ returnedRows: true });
      await expect(run('CREATE TABLE t (a INTEGER)')).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    } finally {
      await session.close();
    }
  });
});
