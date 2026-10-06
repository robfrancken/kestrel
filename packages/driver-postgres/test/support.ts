import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { ConnectParams } from '@suite/driver-api';
import { PUBLIC_DATABASES, testCredentials } from '@suite/test-env';

import { connectPostgres } from '../src/connect';
import type { PostgresSession } from '../src/session';

// Shared helpers for the Docker-backed tests (pnpm test:env:up): the two published Postgres servers.

export const SERVERS = PUBLIC_DATABASES.filter((db) => db.engine === 'postgres').map((db) => ({
  label: db.service,
  host: db.host,
  port: db.port,
  tls: db.tls,
}));

export type Server = (typeof SERVERS)[number];

export const TLS_DIR = path.join(
  process.env['SUITE_TEST_ENV_HOME'] ?? path.join(os.homedir(), '.suite-test-env'),
  'tls',
);
export const tlsFile = (name: string): string => readFileSync(path.join(TLS_DIR, name), 'utf8');

export function paramsFor(server: Server, overrides: Partial<ConnectParams> = {}): ConnectParams {
  return {
    host: server.host,
    port: server.port,
    socketPath: null,
    user: 'postgres',
    password: testCredentials().pgPassword,
    database: 'postgres',
    file: null,
    ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: brand.name,
    connectTimeoutMs: 5000,
    statementTimeoutMs: null,
    ...overrides,
  };
}

export const connect = (server: Server, overrides: Partial<ConnectParams> = {}): Promise<PostgresSession> =>
  connectPostgres(paramsFor(server, overrides), new AbortController().signal);

/** One value from a query on the session's own client (bypasses `execute`). */
export async function scalar(session: PostgresSession, sql: string): Promise<unknown> {
  const { rows } = await session.client.query<Record<string, unknown>>(sql);
  const row = rows[0];
  return row ? Object.values(row)[0] : undefined;
}
