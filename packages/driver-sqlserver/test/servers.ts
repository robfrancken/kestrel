import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ConnectParams } from '@suite/driver-api';
import { PUBLIC_DATABASES, testCredentials, testEnvHome } from '@suite/test-env';

import { connectSqlserver } from '../src/connect';
import type { SqlserverSession } from '../src/session';

// SQL Server 2022 in the shared Docker environment (test/env, spec 04 §2), for the *.integration.test.ts files.
// `pnpm test:env:up` first. WP 5.3 PR 5 adds the `mssql2022` service and SUITE_MSSQL_PASSWORD; until then there is
// no server and these files skip.

const endpoint = PUBLIC_DATABASES.find((db) => (db.engine as string) === 'sqlserver');
export const SERVER = endpoint ? { label: endpoint.service, port: endpoint.port } : null;

export const tlsFile = (name: string): string => readFileSync(path.join(testEnvHome(), 'tls', name), 'utf8');

export function params(overrides: Partial<ConnectParams> = {}): ConnectParams {
  const { mssqlPassword } = testCredentials() as { mssqlPassword?: string };
  return {
    host: '127.0.0.1',
    port: SERVER?.port ?? null,
    socketPath: null,
    user: 'sa',
    password: mssqlPassword ?? null,
    database: 'master',
    file: null,
    ssl: { mode: 'require', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'suite-test',
    connectTimeoutMs: 30_000,
    statementTimeoutMs: null,
    ...overrides,
  };
}

const open: SqlserverSession[] = [];

/** A session the file closes when it ends (`closeAll` in afterAll). */
export async function connect(overrides: Partial<ConnectParams> = {}): Promise<SqlserverSession> {
  const session = await connectSqlserver(params(overrides), new AbortController().signal);
  open.push(session);
  return session;
}

export async function closeAll(): Promise<void> {
  for (const session of open.splice(0)) await session.close().catch(() => undefined);
}
