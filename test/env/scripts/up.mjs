#!/usr/bin/env node
// Starts the shared test environment (spec 04 §2). Safe to run again: it only does what is missing.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertComposeAvailable, compose, ensureSuccess, ownerEnv } from '../src/compose.js';
import {
  cockroachCaFile,
  COMPOSE_PROJECT,
  ensureLibsqlKeys,
  GENERATED_DIR,
  MSSQL,
} from '../src/environment.js';
import { withLock } from '../src/lock.js';
import { runJanitor } from './janitor.mjs';

/**
 * Starts the services and waits until they are healthy: the default ones first, then SQL Server's profile apart, so
 * a SQL Server that doesn't start never stops the others. Throws when the default services fail; answers SQL Server's
 * failure, for after the rest are up, or null.
 * @param {(args: string[]) => { status: number | null }} run docker compose
 * @param {(message: string) => void} [log]
 * @returns {string | null}
 */
export function startServices(run, log = console.log) {
  log('Starting databases and bastions (the first run downloads images and takes a few minutes)…');
  ensureSuccess(run(['up', '-d', '--build', '--wait']), 'docker compose up');
  log('Starting SQL Server (under Rosetta on Apple Silicon it takes a minute or two)…');
  const mssql = run(['--profile', MSSQL.profile, 'up', '-d', '--wait', MSSQL.service]);
  if (mssql.status === 0) return null;
  return (
    `SQL Server (${MSSQL.service}) didn't become healthy (exit code ${mssql.status ?? 'unknown'}); the other ` +
    `services are up. See "docker compose -p ${COMPOSE_PROJECT} logs ${MSSQL.service}". On Apple Silicon, Docker ` +
    "Desktop's Rosetta emulation must be on."
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertComposeAvailable();
  /** @type {string | null} */
  let mssqlProblem;
  try {
    mssqlProblem = await withLock(path.join(GENERATED_DIR, '.lock'), async () => {
      console.log(`Keys and certificates: ${GENERATED_DIR}`);
      ensureSuccess(
        compose(['--profile', 'setup', 'run', '--rm', 'init'], {
          env: /** @type {Record<string, string>} */ (ownerEnv()),
        }),
        'Generating keys',
      );
      // The libSQL server mounts its public key: it has to exist before the server starts.
      ensureLibsqlKeys();
      // CockroachDB's node writes its certificates here; made now, it belongs to this user rather than Docker's.
      mkdirSync(path.dirname(cockroachCaFile()), { recursive: true });
      const problem = startServices((args) => compose(args));
      await runJanitor();
      return problem;
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  if (mssqlProblem !== null) {
    console.error(`FAIL  ${mssqlProblem}`);
    process.exit(1);
  }
  console.log('Test environment is up. Run "pnpm test:env:check" to verify it.');
}
