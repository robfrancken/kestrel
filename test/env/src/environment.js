import { createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Folder holding docker-compose.yml. */
export const ENV_DIR = fileURLToPath(new URL('..', import.meta.url));
export const COMPOSE_PROJECT = 'suite-test';

/**
 * Machine-wide folder for generated keys and certificates. Every worktree shares it because they share the containers.
 * @param {Record<string, string | undefined>} [env]
 */
export function testEnvHome(env = process.env) {
  const override = env['SUITE_TEST_ENV_HOME']?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), '.suite-test-env');
}

export const GENERATED_DIR = testEnvHome();

/**
 * @param {string} text contents of a KEY=VALUE file
 * @returns {Record<string, string>}
 */
export function parseEnvFile(text) {
  /** @type {Record<string, string>} */
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    values[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }
  return values;
}

/** Test-only credentials from test/env/.env. */
export function testCredentials() {
  const values = parseEnvFile(readFileSync(new URL('../.env', import.meta.url), 'utf8'));
  const get = (/** @type {string} */ key) => {
    const value = values[key];
    if (value === undefined) throw new Error(`test/env/.env is missing ${key}`);
    return value;
  };
  return {
    pgPassword: get('SUITE_PG_PASSWORD'),
    mysqlPassword: get('SUITE_MYSQL_PASSWORD'),
    sshUser: get('SUITE_SSH_USER'),
    sshPassword: get('SUITE_SSH_PASSWORD'),
    twoFactorUser: get('SUITE_2FA_USER'),
    twoFactorPassword: get('SUITE_2FA_PASSWORD'),
    totpSecret: get('SUITE_TOTP_SECRET'),
    keyPassphrase: get('SUITE_KEY_PASSPHRASE'),
    mssqlPassword: get('SUITE_MSSQL_PASSWORD'),
  };
}

/**
 * @typedef {{
 *   service: string,
 *   engine: 'postgres' | 'mysql' | 'mariadb' | 'sqlserver',
 *   host: string,
 *   port: number,
 *   tls: boolean,
 * }} DatabaseEndpoint
 */

/**
 * SQL Server (WP 5.3) runs in a compose profile of its own, started and waited for after the other services, so one
 * that doesn't start (it runs under Rosetta on Apple Silicon) fails only its own checks.
 */
export const MSSQL = { service: 'mssql2022', profile: 'mssql' };

/** Databases published on the host (spec 04 §2.2). @type {DatabaseEndpoint[]} */
export const PUBLIC_DATABASES = [
  { service: 'pg14', engine: 'postgres', host: '127.0.0.1', port: 54314, tls: false },
  { service: 'pg18', engine: 'postgres', host: '127.0.0.1', port: 54318, tls: true },
  { service: 'mysql80', engine: 'mysql', host: '127.0.0.1', port: 33080, tls: false },
  { service: 'mysql84', engine: 'mysql', host: '127.0.0.1', port: 33084, tls: true },
  { service: 'mysql9', engine: 'mysql', host: '127.0.0.1', port: 33090, tls: false },
  { service: 'mariadb1011', engine: 'mariadb', host: '127.0.0.1', port: 33111, tls: false },
  { service: 'mariadb118', engine: 'mariadb', host: '127.0.0.1', port: 33118, tls: false },
  { service: MSSQL.service, engine: 'sqlserver', host: '127.0.0.1', port: 31433, tls: true },
];

/** Reachable only through bastion-a → bastion-b; host and port are as seen from bastion-b. @type {DatabaseEndpoint[]} */
export const PRIVATE_DATABASES = [
  { service: 'pg-private', engine: 'postgres', host: 'pg-private', port: 5432, tls: false },
  { service: 'mysql-private', engine: 'mysql', host: 'mysql-private', port: 3306, tls: false },
];

/** First SSH hop, published on the host. */
export const BASTION_A = { service: 'bastion-a', host: '127.0.0.1', port: 22022 };
/** Second SSH hop, as seen from bastion-a. */
export const BASTION_B = { service: 'bastion-b', host: 'bastion-b', port: 22 };

/** PHP 8.3 app server with the fixture Laravel app (run-code tests), published on the host; no 2FA. */
export const PHP_APP = { service: 'php-app', host: '127.0.0.1', port: 22023, appPath: '/var/www/app' };
/** The PHP app server as seen from bastion-a. */
export const PHP_APP_FROM_BASTION = { host: 'php-app', port: 22 };

/**
 * The Server page's lab server (deploy Phase 2 plan PR 17): Ubuntu 24.04 with nginx, PHP 8.3-FPM, Supervisor and cron,
 * passwordless sudo for the test user, and a deploy target beside php-app. Published on the host; no 2FA.
 */
export const SERVER_LAB = { service: 'server-lab', host: '127.0.0.1', port: 22024 };

/**
 * A libSQL server (sqld, WP 5.7) with namespaces and JWT auth, published on the host: Hrana over plain HTTP on `port`,
 * and the admin API, which makes and drops namespaces, on `adminPort`.
 */
export const LIBSQL_SERVER = { service: 'libsql', host: '127.0.0.1', port: 38080, adminPort: 39090 };

/**
 * The Ed25519 key pair the libSQL server checks tokens with, in the generated folder.
 * @param {string} [dir] the generated folder
 */
export function libsqlKeyFiles(dir = GENERATED_DIR) {
  return {
    publicKey: path.join(dir, 'libsql', 'jwt-public.pem'),
    privateKey: path.join(dir, 'libsql', 'jwt-private.pem'),
  };
}

/**
 * Makes the key pair once (`pnpm test:env:up`, before the server starts: it mounts the public key).
 * @param {string} [dir] the generated folder
 */
export function ensureLibsqlKeys(dir = GENERATED_DIR) {
  const files = libsqlKeyFiles(dir);
  if (existsSync(files.publicKey) && existsSync(files.privateKey)) return files;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  mkdirSync(path.dirname(files.publicKey), { recursive: true });
  writeFileSync(files.privateKey, privateKey, { mode: 0o600 });
  // The server reads it as its own user inside the container.
  writeFileSync(files.publicKey, publicKey, { mode: 0o644 });
  return files;
}

/**
 * A token the libSQL server accepts for every namespace: read-write, or read-only (`{"a":"ro"}`).
 * @param {{ readOnly?: boolean }} [options]
 * @param {string} [dir] the generated folder
 */
export function libsqlToken({ readOnly = false } = {}, dir = GENERATED_DIR) {
  const key = createPrivateKey(readFileSync(libsqlKeyFiles(dir).privateKey));
  const part = (/** @type {object} */ value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${part({ alg: 'EdDSA', typ: 'JWT' })}.${part({ a: readOnly ? 'ro' : 'rw' })}`;
  return `${unsigned}.${sign(null, Buffer.from(unsigned), key).toString('base64url')}`;
}

/**
 * Makes or drops a namespace of the libSQL server, through its admin API: a database of its own for a test run.
 * @param {'create' | 'drop'} action
 * @param {string} name
 */
export async function libsqlNamespace(action, name) {
  const url = `http://${LIBSQL_SERVER.host}:${LIBSQL_SERVER.adminPort}/v1/namespaces/${encodeURIComponent(name)}`;
  const response = await fetch(action === 'create' ? `${url}/create` : url, {
    ...(action === 'create'
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }
      : { method: 'DELETE' }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new Error(
      `Couldn't ${action} libSQL namespace ${name}: HTTP ${response.status} ${await response.text()}`,
    );
}

/**
 * The test CA, which signs `tls/server.crt` (valid for localhost and 127.0.0.1), in the generated folder.
 * @param {string} [dir] the generated folder
 */
export function testCaFile(dir = GENERATED_DIR) {
  return path.join(dir, 'tls', 'ca.crt');
}

/**
 * A ClickHouse server (WP 5.5), published on the host: the HTTP interface on `port`, and HTTPS on `httpsPort` with the
 * test CA's server certificate (`testCaFile()`). `user` signs in with the Postgres test password and manages access;
 * `readOnlyUser` has the same password and a profile with `readonly = 1`. Kept out of `PUBLIC_DATABASES`, whose readers
 * assume a TCP driver.
 */
export const CLICKHOUSE_SERVER = {
  service: 'clickhouse',
  host: '127.0.0.1',
  port: 38123,
  httpsPort: 38443,
  user: 'suite',
  readOnlyUser: 'suite_ro1',
};

/**
 * Runs one statement on the ClickHouse server over plain HTTP, with Basic auth, and answers its output (TabSeparated
 * unless the statement names a format).
 * @param {string} sql
 * @param {{ user?: string, password?: string }} [options] `user` by default, with the Postgres test password
 */
export async function clickhouseQuery(sql, { user = CLICKHOUSE_SERVER.user, password } = {}) {
  const credentials = Buffer.from(`${user}:${password ?? testCredentials().pgPassword}`).toString('base64');
  const response = await fetch(`http://${CLICKHOUSE_SERVER.host}:${CLICKHOUSE_SERVER.port}/`, {
    method: 'POST',
    headers: { authorization: `Basic ${credentials}` },
    body: sql,
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.text();
  if (!response.ok)
    throw new Error(`ClickHouse answered HTTP ${response.status}: ${body.slice(0, 500).trim()}`);
  return body;
}

/**
 * A secure CockroachDB node (WP 5.6), published on the host, in a compose profile of its own. `user` signs in with the
 * Postgres test password over TLS; the node's certificate, from the CA in `cockroachCaFile()`, names 127.0.0.1.
 */
export const COCKROACH_SERVER = {
  service: 'cockroachdb',
  profile: 'cockroachdb',
  host: '127.0.0.1',
  port: 36257,
  user: 'suite',
};

/**
 * The compose profiles of services `pnpm test:env:up` starts apart, after the others, so one that doesn't start
 * leaves the rest up: SQL Server's and CockroachDB's. `status` and `down` name them all.
 */
export const SEPARATE_PROFILES = [MSSQL.profile, COCKROACH_SERVER.profile];

/**
 * Why the CockroachDB image can't take `password`, or null: its entrypoint pastes the password into SQL unescaped.
 * @param {string} password
 */
export function cockroachPasswordProblem(password) {
  return password.includes("'")
    ? 'SUITE_PG_PASSWORD holds a quote, which the CockroachDB image pastes into SQL unescaped: choose one without.'
    : null;
}

/**
 * The CA the CockroachDB node generates on its first start, in the generated folder.
 * @param {string} [dir] the generated folder
 */
export function cockroachCaFile(dir = GENERATED_DIR) {
  return path.join(dir, 'cockroach', 'certs', 'ca.crt');
}

/** Every database service, for the janitor. @type {DatabaseEndpoint[]} */
export const ALL_DATABASES = [...PUBLIC_DATABASES, ...PRIVATE_DATABASES];
