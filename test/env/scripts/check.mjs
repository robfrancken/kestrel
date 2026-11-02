#!/usr/bin/env node
// Verifies every database, TLS and SSH path of the test environment (WP 0.1 acceptance criterion 6).
import { readFileSync } from 'node:fs';
import https from 'node:https';
import path from 'node:path';

import pg from 'pg';

import {
  CLICKHOUSE_SERVER,
  clickhouseQuery,
  COCKROACH_SERVER,
  cockroachCaFile,
  cockroachPasswordProblem,
  GENERATED_DIR,
  LIBSQL_SERVER,
  libsqlToken,
  PUBLIC_DATABASES,
  testCredentials,
} from '../src/environment.js';
import { expectFailure, selectOne } from './db-checks.mjs';
import { phpAppChecks, sshChecks } from './ssh-checks.mjs';

/** @param {string} file */
const tls = (file) => readFileSync(path.join(GENERATED_DIR, 'tls', file), 'utf8');

const libsqlUrl = `http://${LIBSQL_SERVER.host}:${LIBSQL_SERVER.port}`;

/**
 * Runs `SELECT 1` on the libSQL server's default namespace over Hrana 2, and returns the HTTP status.
 * @param {string | null} token
 */
async function libsqlSelectOne(token) {
  const response = await fetch(`${libsqlUrl}/v2/pipeline`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({
      baton: null,
      requests: [{ type: 'execute', stmt: { sql: 'SELECT 1' } }, { type: 'close' }],
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.text();
  if (response.ok && JSON.parse(body).results?.[0]?.type !== 'ok')
    throw new Error(`SELECT 1 failed: ${body}`);
  return response.status;
}

/** The libSQL server answers its health check, a signed token, and refuses a request without one. */
const libsqlChecks = () => [
  {
    name: 'libsql: health',
    run: async () => {
      const response = await fetch(`${libsqlUrl}/health`, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`/health answered ${response.status}`);
    },
  },
  {
    name: 'libsql: SELECT 1 with a signed token',
    run: async () => {
      const status = await libsqlSelectOne(libsqlToken());
      if (status !== 200) throw new Error(`the pipeline answered ${status}`);
    },
  },
  {
    name: 'libsql: refused without a token',
    run: async () => {
      const status = await libsqlSelectOne(null);
      if (status !== 401) throw new Error(`expected 401, got ${status}`);
    },
  },
];

/**
 * Signs in to the CockroachDB node as its password user, with TLS verify-full at 127.0.0.1 against `ca`, and runs
 * `select 1`.
 * @param {string} ca
 */
async function cockroachSelectOne(ca) {
  const client = new pg.Client({
    host: COCKROACH_SERVER.host,
    port: COCKROACH_SERVER.port,
    user: COCKROACH_SERVER.user,
    password: testCredentials().pgPassword,
    database: 'defaultdb',
    ssl: { ca },
    connectionTimeoutMillis: 15_000,
  });
  await client.connect();
  try {
    const result = await client.query('select 1 as one');
    if (Number(result.rows[0]?.one) !== 1) throw new Error('select 1 returned an unexpected result');
  } finally {
    await client.end();
  }
}

/** The CockroachDB node (WP 5.6): its password user over verified TLS, and a password its image can use. */
const cockroachChecks = () => [
  {
    name: 'cockroachdb: SUITE_PG_PASSWORD has no quote',
    run: async () => {
      const problem = cockroachPasswordProblem(testCredentials().pgPassword);
      if (problem !== null) throw new Error(problem);
    },
  },
  {
    name: 'cockroachdb: TLS verify-full at 127.0.0.1 with the node’s CA',
    run: () => cockroachSelectOne(readFileSync(cockroachCaFile(), 'utf8')),
  },
  {
    name: 'cockroachdb: TLS refused with an unrelated CA',
    run: () => expectFailure(() => cockroachSelectOne(tls('other-ca.crt'))),
  },
];

/**
 * Asks the ClickHouse server's /ping over HTTPS, verifying its certificate against `ca` for 127.0.0.1 (verify-full).
 * @param {string} ca
 */
function clickhouseHttpsPing(ca) {
  return new Promise((resolve, reject) => {
    const request = https.get(
      { host: CLICKHOUSE_SERVER.host, port: CLICKHOUSE_SERVER.httpsPort, path: '/ping', ca, timeout: 15_000 },
      (response) => {
        response.resume();
        if (response.statusCode === 200) resolve(undefined);
        else reject(new Error(`/ping answered ${response.statusCode}`));
      },
    );
    request.on('timeout', () => request.destroy(new Error('timed out')));
    request.on('error', reject);
  });
}

/** The ClickHouse server (WP 5.5): /ping, both users over HTTP, and HTTPS verified with the test CA. */
const clickhouseChecks = () => [
  {
    name: 'clickhouse: ping',
    run: async () => {
      const url = `http://${CLICKHOUSE_SERVER.host}:${CLICKHOUSE_SERVER.port}/ping`;
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error(`/ping answered ${response.status}`);
    },
  },
  {
    name: `clickhouse: SELECT 1 as ${CLICKHOUSE_SERVER.user}`,
    run: async () => {
      if ((await clickhouseQuery('SELECT 1')).trim() !== '1')
        throw new Error('SELECT 1 returned an unexpected result');
    },
  },
  {
    name: `clickhouse: ${CLICKHOUSE_SERVER.readOnlyUser} is read-only`,
    run: async () => {
      const readonly = await clickhouseQuery("SELECT getSetting('readonly')", {
        user: CLICKHOUSE_SERVER.readOnlyUser,
      });
      if (readonly.trim() !== '1') throw new Error(`readonly is ${readonly.trim()}, expected 1`);
    },
  },
  {
    name: 'clickhouse: HTTPS verified with the test CA at 127.0.0.1',
    run: () => clickhouseHttpsPing(tls('ca.crt')),
  },
  {
    name: 'clickhouse: HTTPS refused with an unrelated CA',
    run: () => expectFailure(() => clickhouseHttpsPing(tls('other-ca.crt'))),
  },
];

/** @type {{ name: string, run: () => Promise<void> }[]} */
const checks = [
  ...PUBLIC_DATABASES.map((db) => ({ name: `${db.service}: direct connection`, run: () => selectOne(db) })),
  ...PUBLIC_DATABASES.filter((db) => db.tls).flatMap((db) => [
    {
      name: `${db.service}: TLS verified with the test CA`,
      run: () => selectOne(db, { ssl: { ca: tls('ca.crt'), servername: 'localhost' } }),
    },
    {
      name: `${db.service}: TLS refused with an unrelated CA`,
      run: () =>
        expectFailure(() => selectOne(db, { ssl: { ca: tls('other-ca.crt'), servername: 'localhost' } })),
    },
  ]),
  ...libsqlChecks(),
  ...clickhouseChecks(),
  ...cockroachChecks(),
  ...sshChecks(),
  ...phpAppChecks(),
];

let failures = 0;
for (const check of checks) {
  try {
    await check.run();
    console.log(`ok    ${check.name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL  ${check.name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(
  failures === 0 ? `All ${checks.length} checks passed.` : `${failures} of ${checks.length} checks failed.`,
);
process.exit(failures === 0 ? 0 : 1);
