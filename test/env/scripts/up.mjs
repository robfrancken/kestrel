#!/usr/bin/env node
// Starts the shared test environment (spec 04 §2). Safe to run again: it only does what is missing.
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { assertComposeAvailable, compose, ensureSuccess, ownerEnv } from '../src/compose.js';
import { cockroachCaFile, ensureLibsqlKeys, GENERATED_DIR } from '../src/environment.js';
import { withLock } from '../src/lock.js';
import { runJanitor } from './janitor.mjs';

assertComposeAvailable();
try {
  await withLock(path.join(GENERATED_DIR, '.lock'), () => {
    console.log(`Keys and certificates: ${GENERATED_DIR}`);
    ensureSuccess(
      compose(['--profile', 'setup', 'run', '--rm', 'init'], { env: ownerEnv() }),
      'Generating keys',
    );
    // The libSQL server mounts its public key: it has to exist before the server starts.
    ensureLibsqlKeys();
    // CockroachDB's node writes its certificates here; made now, it belongs to this user rather than Docker's.
    mkdirSync(path.dirname(cockroachCaFile()), { recursive: true });
    console.log('Starting databases and bastions (the first run downloads images and takes a few minutes)…');
    ensureSuccess(compose(['up', '-d', '--build', '--wait']), 'docker compose up');
    runJanitor();
  });
  console.log('Test environment is up. Run "pnpm test:env:check" to verify it.');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
