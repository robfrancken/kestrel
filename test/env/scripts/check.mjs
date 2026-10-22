#!/usr/bin/env node
// Verifies every database, TLS and SSH path of the test environment (WP 0.1 acceptance criterion 6).
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { GENERATED_DIR, LIBSQL_SERVER, libsqlToken, PUBLIC_DATABASES } from '../src/environment.js';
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
