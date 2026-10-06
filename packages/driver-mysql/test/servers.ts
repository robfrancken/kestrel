import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ConnectParams } from '@suite/driver-api';
import { PUBLIC_DATABASES, testCredentials, testEnvHome } from '@suite/test-env';
import mysql from 'mysql2/promise';

import type { Flavor } from '../src/flavor';

// The five MySQL and MariaDB servers of the shared Docker environment (test/env, spec 04 §2), for the
// *.integration.test.ts and *.conformance.test.ts files. `pnpm test:env:up` first.

export interface TestServer {
  label: string;
  flavor: Flavor;
  port: number;
  tls: boolean;
}

export const SERVERS: TestServer[] = PUBLIC_DATABASES.filter(
  (db) => db.engine === 'mysql' || db.engine === 'mariadb',
).map((db) => ({ label: db.service, flavor: db.engine as Flavor, port: db.port, tls: db.tls }));

export const MYSQL_SERVERS = SERVERS.filter((s) => s.flavor === 'mysql');
export const MARIADB_SERVERS = SERVERS.filter((s) => s.flavor === 'mariadb');
export const TLS_SERVER = SERVERS.find((s) => s.tls) ?? SERVERS[0];

export const PASSWORD = testCredentials().mysqlPassword;

export const tlsFile = (name: string): string => readFileSync(path.join(testEnvHome(), 'tls', name), 'utf8');

export function params(server: TestServer, overrides: Partial<ConnectParams> = {}): ConnectParams {
  return {
    host: '127.0.0.1',
    port: server.port,
    socketPath: null,
    user: 'root',
    password: PASSWORD,
    database: null,
    file: null,
    // TLS where the server offers it: root's caching_sha2_password then needs no RSA key retrieval.
    ssl: { mode: 'prefer', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'driver-mysql tests',
    connectTimeoutMs: 10_000,
    statementTimeoutMs: null,
    ...overrides,
  };
}

/** Runs setup statements as root with mysql2 directly, independent of the driver under test. */
export async function asRoot(server: TestServer, statements: string[]): Promise<unknown[]> {
  const connection = await mysql.createConnection({
    host: '127.0.0.1',
    port: server.port,
    user: 'root',
    password: PASSWORD,
    ssl: server.flavor === 'mysql' ? { rejectUnauthorized: false } : undefined,
  });
  try {
    const results: unknown[] = [];
    for (const sql of statements) results.push((await connection.query(sql))[0]);
    return results;
  } finally {
    await connection.end();
  }
}
