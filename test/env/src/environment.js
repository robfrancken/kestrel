import { readFileSync } from 'node:fs';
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
  };
}

/**
 * @typedef {{ service: string, engine: 'postgres' | 'mysql' | 'mariadb', host: string, port: number, tls: boolean }}
 *   DatabaseEndpoint
 */

/** Databases published on the host (spec 04 §2.2). @type {DatabaseEndpoint[]} */
export const PUBLIC_DATABASES = [
  { service: 'pg14', engine: 'postgres', host: '127.0.0.1', port: 54314, tls: false },
  { service: 'pg18', engine: 'postgres', host: '127.0.0.1', port: 54318, tls: true },
  { service: 'mysql80', engine: 'mysql', host: '127.0.0.1', port: 33080, tls: false },
  { service: 'mysql84', engine: 'mysql', host: '127.0.0.1', port: 33084, tls: true },
  { service: 'mysql9', engine: 'mysql', host: '127.0.0.1', port: 33090, tls: false },
  { service: 'mariadb1011', engine: 'mariadb', host: '127.0.0.1', port: 33111, tls: false },
  { service: 'mariadb118', engine: 'mariadb', host: '127.0.0.1', port: 33118, tls: false },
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

/** Every database service, for the janitor. @type {DatabaseEndpoint[]} */
export const ALL_DATABASES = [...PUBLIC_DATABASES, ...PRIVATE_DATABASES];
