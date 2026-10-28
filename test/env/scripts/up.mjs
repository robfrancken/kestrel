#!/usr/bin/env node
// Starts the shared test environment (spec 04 §2). Safe to run again: it only does what is missing.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertComposeAvailable, compose, ensureSuccess, ownerEnv } from '../src/compose.js';
import {
  COCKROACH_SERVER,
  cockroachCaFile,
  cockroachPasswordProblem,
  COMPOSE_PROJECT,
  ensureLibsqlKeys,
  GENERATED_DIR,
  MSSQL,
  testCredentials,
} from '../src/environment.js';
import { withLock } from '../src/lock.js';
import { runJanitor } from './janitor.mjs';

/** The services in profiles of their own (SEPARATE_PROFILES), in the order they start, and what to say about each. */
const SEPARATE = [
  {
    ...MSSQL,
    name: 'SQL Server',
    starting: 'Starting SQL Server (under Rosetta on Apple Silicon it takes a minute or two)…',
    hint: " On Apple Silicon, Docker Desktop's Rosetta emulation must be on.",
  },
  {
    service: COCKROACH_SERVER.service,
    profile: COCKROACH_SERVER.profile,
    name: 'CockroachDB',
    starting: 'Starting CockroachDB…',
    hint: '',
  },
];

/**
 * Starts the services and waits until they are healthy: the default ones first, then each profile of its own apart
 * (SQL Server's, CockroachDB's), so one that doesn't start never stops the others. Throws when the default services
 * fail; answers the separate services' failures, for after the rest are up.
 * @param {(args: string[]) => { status: number | null }} run docker compose
 * @param {(message: string) => void} [log]
 * @returns {string[]}
 */
export function startServices(run, log = console.log) {
  log('Starting databases and bastions (the first run downloads images and takes a few minutes)…');
  ensureSuccess(run(['up', '-d', '--build', '--wait']), 'docker compose up');
  return SEPARATE.flatMap(({ service, profile, name, starting, hint }) => {
    log(starting);
    const { status } = run(['--profile', profile, 'up', '-d', '--wait', service]);
    if (status === 0) return [];
    return [
      `${name} (${service}) didn't become healthy (exit code ${status ?? 'unknown'}); the other services are up. ` +
        `See "docker compose -p ${COMPOSE_PROJECT} logs ${service}".${hint}`,
    ];
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertComposeAvailable();
  // Before compose runs anything: the CockroachDB image would paste the password into SQL as it is.
  const passwordProblem = cockroachPasswordProblem(testCredentials().pgPassword);
  if (passwordProblem !== null) {
    console.error(passwordProblem);
    process.exit(1);
  }
  /** @type {string[]} */
  let problems;
  try {
    problems = await withLock(path.join(GENERATED_DIR, '.lock'), async () => {
      console.log(`Keys and certificates: ${GENERATED_DIR}`);
      ensureSuccess(
        compose(['--profile', 'setup', 'run', '--rm', 'init'], {
          env: /** @type {Record<string, string>} */ (ownerEnv()),
        }),
        'Generating keys',
      );
      // The libSQL server mounts its public key: it has to exist before the server starts.
      ensureLibsqlKeys();
      // CockroachDB's node writes its certificates here, its CA key too; made now, it belongs to this user alone.
      mkdirSync(path.dirname(cockroachCaFile()), { recursive: true, mode: 0o700 });
      const problem = startServices((args) => compose(args));
      await runJanitor();
      return problem;
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
  for (const problem of problems) console.error(`FAIL  ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log('Test environment is up. Run "pnpm test:env:check" to verify it.');
}
