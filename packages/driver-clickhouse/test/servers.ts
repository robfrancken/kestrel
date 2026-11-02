import type { ConnectParams } from '@suite/driver-api';
import { CLICKHOUSE_SERVER, clickhouseQuery, testCredentials, testDatabaseName } from '@suite/test-env';

import { connectClickhouse } from '../src/connect';
import type { ClickhouseSession } from '../src/session';

// The ClickHouse server of the shared Docker environment (test/env, WP 5.5 PR 5), for the *.integration.test.ts files.
// `pnpm test:env:up` first. Requests go to this computer only, so a plain fetch stands in for the gate's; it records
// each request's query id, which the cancel tests look for in system.processes.

/** Each request's query id and statement, in order. */
export const sent: { id: string; sql: string }[] = [];

/** The query id of the last request whose statement starts with `sql`. */
export const idOf = (sql: string): string => {
  const found = sent.findLast((request) => request.sql.startsWith(sql));
  if (found === undefined) throw new Error(`No request for ${sql}`);
  return found.id;
};

export function serverParams(overrides: Partial<ConnectParams> = {}): ConnectParams {
  return {
    host: CLICKHOUSE_SERVER.host,
    port: CLICKHOUSE_SERVER.port,
    socketPath: null,
    user: CLICKHOUSE_SERVER.user,
    password: testCredentials().pgPassword,
    database: null,
    file: null,
    ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'suite-test',
    connectTimeoutMs: 15_000,
    statementTimeoutMs: null,
    fetch: (url, init) => {
      const id = new URL(url).searchParams.get('query_id');
      if (id !== null) sent.push({ id, sql: typeof init.body === 'string' ? init.body.trim() : '' });
      return fetch(url, init);
    },
    ...overrides,
  };
}

const open: ClickhouseSession[] = [];

export async function connect(overrides: Partial<ConnectParams> = {}): Promise<ClickhouseSession> {
  const session = await connectClickhouse(serverParams(overrides), new AbortController().signal);
  open.push(session);
  return session;
}

export async function closeAll(): Promise<void> {
  await Promise.all(open.splice(0).map((session) => session.close()));
}

/** A fresh database for one file, dropped by `dropScratch` (and by the janitor, if a run dies). */
export async function scratchDatabase(suite: string): Promise<string> {
  const name = testDatabaseName(suite);
  await clickhouseQuery(`CREATE DATABASE \`${name}\``);
  return name;
}

export const dropScratch = (name: string): Promise<string> =>
  clickhouseQuery(`DROP DATABASE IF EXISTS \`${name}\` SYNC`);

/** Whether a query with this id still runs. */
export async function running(queryId: string): Promise<boolean> {
  const answer = await clickhouseQuery(`SELECT count() FROM system.processes WHERE query_id = '${queryId}'`);
  return answer.trim() !== '0';
}

/** Polls until the query is gone from system.processes, and answers how long that took, or null after `withinMs`. */
export async function goneWithin(queryId: string, withinMs: number): Promise<number | null> {
  const started = Date.now();
  while (Date.now() - started <= withinMs) {
    if (!(await running(queryId))) return Date.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return null;
}
