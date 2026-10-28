#!/usr/bin/env node
// Stops the shared test environment. This affects every worktree on this machine.
import path from 'node:path';

import { assertComposeAvailable, compose, ensureSuccess } from '../src/compose.js';
import { GENERATED_DIR, MSSQL } from '../src/environment.js';
import { withLock } from '../src/lock.js';

assertComposeAvailable();
try {
  await withLock(path.join(GENERATED_DIR, '.lock'), () => {
    // With SQL Server's profile, so its container goes too.
    ensureSuccess(
      compose(['--profile', MSSQL.profile, 'down', '--volumes', '--remove-orphans']),
      'docker compose down',
    );
  });
  console.log(`Test environment stopped. Keys and certificates are kept in ${GENERATED_DIR}.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
