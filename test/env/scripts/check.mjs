#!/usr/bin/env node
// Verifies every database, TLS and SSH path of the test environment (WP 0.1 acceptance criterion 6).
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { GENERATED_DIR, PUBLIC_DATABASES } from '../src/environment.js';
import { expectFailure, selectOne } from './db-checks.mjs';
import { phpAppChecks, sshChecks } from './ssh-checks.mjs';

/** @param {string} file */
const tls = (file) => readFileSync(path.join(GENERATED_DIR, 'tls', file), 'utf8');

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
