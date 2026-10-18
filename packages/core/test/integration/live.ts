import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ColumnDefinition, ConnectionConfig, ObjectRef } from '@suite/contracts';
import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';

import { createMemoryStore, silentLogger } from '#core/index';
import { createRuntime } from '#core/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { createDriverRegistry } from '#core/server/drivers';
import { connectionConfig, fakeMain, recordingEvents, windowA } from '../runtime/fakes';

// The 1.6d services against the shared Docker servers (test/env, `pnpm test:env:up`): one runtime per test with a
// fresh test database, created and dropped through the core itself.

export type Engine = 'postgres' | 'mysql' | 'mariadb';

export interface Server {
  label: string;
  engine: Engine;
  port: number;
}

/** The servers published by test/env (its README), by service name. */
const SERVERS: Record<string, Server> = {
  pg14: { label: 'pg14', engine: 'postgres', port: 54314 },
  pg18: { label: 'pg18', engine: 'postgres', port: 54318 },
  mysql80: { label: 'mysql80', engine: 'mysql', port: 33080 },
  mysql84: { label: 'mysql84', engine: 'mysql', port: 33084 },
  mariadb118: { label: 'mariadb118', engine: 'mariadb', port: 33118 },
};

export const server = (service: string): Server => {
  const found = SERVERS[service];
  if (!found) throw new Error(`No test server ${service}`);
  return found;
};

/** Test-only credentials from test/env/.env (read directly: @suite/test-env is plain JS without types). */
export function credential(key: string): string {
  const text = readFileSync(new URL('../../../../test/env/.env', import.meta.url), 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const [name, ...value] = line.trim().split('=');
    if (name === key) return value.join('=').trim();
  }
  throw new Error(`test/env/.env is missing ${key}`);
}

/** The password of `target`'s superuser (`postgres` or `root`, test/env's README). */
export const superuserPassword = (target: Server): string =>
  credential(target.engine === 'postgres' ? 'SUITE_PG_PASSWORD' : 'SUITE_MYSQL_PASSWORD');

/** A connection to `target` as its superuser, on database `postgres` (Postgres) or none (MySQL, MariaDB). */
export function serverConnection(
  target: Server,
  overrides: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {},
): Omit<ConnectionConfig, 'storedSecrets'> {
  return connectionConfig({
    engine: target.engine,
    host: '127.0.0.1',
    port: target.port,
    user: target.engine === 'postgres' ? 'postgres' : 'root',
    database: target.engine === 'postgres' ? 'postgres' : null,
    safeMode: 'off',
    ssl: {
      mode: target.engine === 'postgres' ? 'disable' : 'prefer',
      caFile: null,
      certFile: null,
      keyFile: null,
    },
    ...overrides,
  });
}

/** suite_<yyMMddHHmm><4 random>_<suite>, the name test/env's cleanup recognises (its README). */
function testDatabaseName(suite: string): string {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(2, 12);
  const random = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `suite_${stamp}${random}_${suite}`;
}

const run = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** A runtime with connection `db` open on a new test database of `target`; `cleanup()` drops it. */
export async function liveDatabase(target: Server) {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-core-integration-'));
  const database = testDatabaseName('core16d');
  const store = createMemoryStore();
  const password = superuserPassword(target);
  for (const [id, db] of [
    ['admin', target.engine === 'postgres' ? 'postgres' : null],
    ['db', database],
  ] as const) {
    store.connections.save(serverConnection(target, { id, name: id, database: db }));
    store.secrets.set(id, 'dbPassword', { ciphertext: `enc:${password}`, backend: 'test' });
  }
  const events = recordingEvents();
  const runtime = createRuntime({
    store,
    main: fakeMain().main,
    drivers: createDriverRegistry([postgresDescriptor, mysqlDescriptor, mariadbDescriptor]),
    events,
    logger: silentLogger,
    paths: { dataDir: root, tempDir: path.join(root, 'tmp'), logsDir: path.join(root, 'logs') },
  });
  const internals = runtimeInternals(runtime);
  await runtime.connections.open('admin', windowA);
  const quote = target.engine === 'postgres' ? `"${database}"` : `\`${database}\``;
  const admin = await internals.connections.session('admin', 'tab:admin');
  await admin.execute(`CREATE DATABASE ${quote}`, run());
  await runtime.connections.open('db', windowA);

  async function cleanup(): Promise<void> {
    await runtime.connections.close('db', windowA).catch(() => undefined);
    await admin.execute(`DROP DATABASE IF EXISTS ${quote}`, run()).catch(() => undefined);
    await runtime.connections.close('admin', windowA).catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }

  /** A ref to a table in the test database (Postgres: schema public; MySQL: the database itself). */
  const ref = (name: string): ObjectRef => ({
    connectionId: 'db',
    database,
    schema: target.engine === 'postgres' ? 'public' : null,
    name,
    kind: 'table',
  });

  return { runtime, internals, events, store, database, ref, cleanup };
}

export function column(
  name: string,
  dataType: string,
  overrides: Partial<ColumnDefinition> = {},
): ColumnDefinition {
  return {
    name,
    dataType,
    nullable: true,
    default: { kind: 'none' },
    autoIncrement: false,
    comment: null,
    collation: null,
    ...overrides,
  };
}

/** Creates `items (id auto-increment primary key, label text)` through structure.apply. */
export async function createItems(live: Awaited<ReturnType<typeof liveDatabase>>, engine: Engine) {
  const ref = live.ref('items');
  const applied = await live.internals.structure.apply('db', live.database, {
    kind: 'createTable',
    table: {
      database: live.database,
      schema: ref.schema,
      name: ref.name,
      columns: [
        column('id', engine === 'postgres' ? 'integer' : 'int', { nullable: false, autoIncrement: true }),
        column('label', engine === 'postgres' ? 'text' : 'varchar(100)'),
      ],
      primaryKey: ['id'],
      indexes: [],
      foreignKeys: [],
      checks: [],
      uniques: [],
      comment: null,
      options: {},
    },
  });
  if (applied.status !== 'applied') throw new Error('createTable asked for confirmation');
  return ref;
}
