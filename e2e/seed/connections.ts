import { existsSync } from 'node:fs';
import path from 'node:path';

import type { ConnectionConfig, ConnectionDraft, EngineId } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { userFolder, type PickPaths } from '../fixtures/dialogs';
import { testEnv } from './test-env';

// Connections created through the core client (WP 2.9 item 2). Databases come from the Docker test environment
// (test/env), or from natively installed servers named by E2E_POSTGRES_URL / E2E_MYSQL_URL / E2E_MARIADB_URL
// (`postgres://user:password@host:port`), which the macOS and Windows CI jobs set.

export interface DatabaseEndpoint {
  host: string;
  port: number;
  user: string;
  password: string;
}

type ServerEngine = 'postgres' | 'mysql' | 'mariadb';

/** The Docker services used by default: the versions macOS and Windows install natively (04 §2.5). */
const DOCKER_SERVICE: Record<ServerEngine, string> = {
  postgres: 'pg18',
  mysql: 'mysql84',
  mariadb: 'mariadb118',
};

async function dockerPassword(engine: ServerEngine): Promise<string | null> {
  try {
    const credentials = (await testEnv()).testCredentials();
    return engine === 'postgres' ? credentials.pgPassword : credentials.mysqlPassword;
  } catch {
    return null; // no test/env/.env: no Docker environment
  }
}

/** Where the `engine` server for these tests is, or null when none is configured. */
export async function databaseEndpoint(engine: ServerEngine): Promise<DatabaseEndpoint | null> {
  const url = process.env[`E2E_${engine.toUpperCase()}_URL`];
  if (url) {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: Number(parsed.port),
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
    };
  }
  const { PUBLIC_DATABASES } = await testEnv();
  const service = PUBLIC_DATABASES.find((database) => database.service === DOCKER_SERVICE[engine]);
  const password = await dockerPassword(engine);
  if (!service || password === null) return null;
  return {
    host: service.host,
    port: service.port,
    user: engine === 'postgres' ? 'postgres' : 'root',
    password,
  };
}

/** The key that logs in as `suite` on both bastions. */
export async function sshKeyFile(): Promise<string> {
  return path.join((await testEnv()).testEnvHome(), 'ssh', 'id_ed25519');
}

/** The first SSH hop, as the test machine reaches it. */
export async function bastionEndpoint(): Promise<{ host: string; port: number }> {
  const { BASTION_A } = await testEnv();
  return { host: BASTION_A.host, port: BASTION_A.port };
}

let counter = 0;
const uniqueName = (prefix: string): string => `${prefix} ${process.pid}-${++counter}`;

/**
 * A complete draft with neutral defaults: local, no TLS, no SSH, and safe mode off so seeding SQL needs no
 * confirmation. Specs that exercise the safety gate pass `safeMode` (or `environment`) themselves.
 */
export function draft(engine: EngineId, fields: Partial<ConnectionDraft> = {}): ConnectionDraft {
  return {
    name: uniqueName(engine),
    engine,
    groupId: null,
    color: null,
    environment: 'local',
    safeMode: 'off',
    host: null,
    port: null,
    socketPath: null,
    database: null,
    user: null,
    file: null,
    ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
    ...fields,
  };
}

export async function saveConnection(
  core: CoreClient,
  connection: ConnectionDraft,
): Promise<ConnectionConfig> {
  return core.connections.save({ draft: connection });
}

/**
 * A SQLite database file, created on first open, that the user picked as the connection's database (ROB-121): by
 * default a new one in the test's folder for picked files (userFolder), since the core refuses the app's own folders.
 */
export async function sqliteConnection(
  core: CoreClient,
  pick: PickPaths,
  options: { name?: string; file?: string } = {},
): Promise<ConnectionConfig> {
  const file = options.file ?? path.join(userFolder(), `${options.name ?? `db-${++counter}`}.sqlite`);
  await pick('database', [file]);
  return saveConnection(
    core,
    draft('sqlite', { name: options.name ?? uniqueName('sqlite'), file, options: { create: 'true' } }),
  );
}

async function serverConnection(
  core: CoreClient,
  engine: ServerEngine,
  database: string | null,
  name?: string,
): Promise<ConnectionConfig> {
  const endpoint = await databaseEndpoint(engine);
  if (!endpoint) throw new Error(`No ${engine} server configured; declare requires: ['${engine}'].`);
  return saveConnection(
    core,
    draft(engine, {
      name: name ?? uniqueName(engine),
      host: endpoint.host,
      port: endpoint.port,
      user: endpoint.user,
      database,
      ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
      secrets: { dbPassword: endpoint.password },
      secretPolicy: { dbPassword: 'store' },
    }),
  );
}

/** A Postgres connection, to the server's `postgres` database unless `database` is given. */
export function postgresConnection(
  core: CoreClient,
  database = 'postgres',
  name?: string,
): Promise<ConnectionConfig> {
  return serverConnection(core, 'postgres', database, name);
}

/** A MySQL connection, to no default database unless `database` is given. */
export function mysqlConnection(
  core: CoreClient,
  database: string | null = null,
  name?: string,
): Promise<ConnectionConfig> {
  return serverConnection(core, 'mysql', database, name);
}

export function mariadbConnection(
  core: CoreClient,
  database: string | null = null,
  name?: string,
): Promise<ConnectionConfig> {
  return serverConnection(core, 'mariadb', database, name);
}

/** `pg-private`, reachable only through bastion-a → bastion-b with the test key, picked as a key (Docker only). */
export async function sshPostgresConnection(
  core: CoreClient,
  pick: PickPaths,
  name?: string,
): Promise<ConnectionConfig> {
  const { BASTION_A, BASTION_B, PRIVATE_DATABASES, testCredentials } = await testEnv();
  const keyFile = await sshKeyFile();
  if (!existsSync(keyFile)) throw new Error(`No SSH key at ${keyFile}; run "pnpm test:env:up".`);
  await pick('key', [keyFile]);
  const target = PRIVATE_DATABASES.find((database) => database.service === 'pg-private');
  if (!target) throw new Error('pg-private is missing from @suite/test-env.');
  const user = testCredentials().sshUser;
  return saveConnection(
    core,
    draft('postgres', {
      name: name ?? uniqueName('pg-private'),
      host: target.host,
      port: target.port,
      user: 'postgres',
      database: 'postgres',
      ssh: {
        hops: [
          { alias: null, host: BASTION_A.host, port: BASTION_A.port, user, auth: 'key', keyFile },
          { alias: null, host: BASTION_B.host, port: BASTION_B.port, user, auth: 'key', keyFile },
        ],
      },
      secrets: { dbPassword: testCredentials().pgPassword },
      secretPolicy: { dbPassword: 'store' },
    }),
  );
}
