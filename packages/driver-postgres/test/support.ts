import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { ConnectParams, DriverSession, ExecuteOptions, ExecuteResult } from '@suite/driver-api';
import { PUBLIC_DATABASES, testCredentials, testDatabaseName } from '@suite/test-env';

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

/** A fresh database for one test file, dropped by `drop()`. */
export async function scratchDatabase(server: Server, suite: string) {
  const name = testDatabaseName(suite);
  const admin = await connect(server);
  await admin.client.query(`CREATE DATABASE "${name}"`);
  return {
    name,
    connect: (overrides: Partial<ConnectParams> = {}) => connect(server, { database: name, ...overrides }),
    async drop(): Promise<void> {
      await admin.client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`).catch(() => undefined);
      await admin.close();
    },
  };
}

export interface Collected {
  columns: ColumnMeta[];
  rows: CellValue[][];
  notices: string[];
  batches: number;
  columnCalls: number;
  result: ExecuteResult;
}

/** Runs one statement through `execute` and collects what it streams. */
export async function run(
  session: DriverSession,
  sql: string,
  options: Partial<ExecuteOptions> = {},
): Promise<Collected> {
  const out: Omit<Collected, 'result'> = { columns: [], rows: [], notices: [], batches: 0, columnCalls: 0 };
  const result = await session.execute(sql, {
    signal: new AbortController().signal,
    batchSize: 1000,
    onColumns(columns) {
      out.columns = columns;
      out.columnCalls++;
    },
    onRows(rows) {
      out.batches++;
      out.rows.push(...rows);
      return Promise.resolve();
    },
    onNotice: (message) => out.notices.push(message),
    ...options,
  });
  return { ...out, result };
}
