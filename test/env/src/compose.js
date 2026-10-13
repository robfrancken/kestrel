import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { ENV_DIR, GENERATED_DIR } from './environment.js';

/** Oldest Docker Compose version the environment is tested with. */
export const MIN_COMPOSE_VERSION = /** @type {const} */ ([2, 10, 0]);

/**
 * @param {string} output of `docker compose version`, e.g. "Docker Compose version v2.29.1-desktop.1"
 * @returns {[number, number, number] | null}
 */
export function parseComposeVersion(output) {
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(output);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * @param {readonly number[]} version
 * @param {readonly number[]} minimum
 */
export function isAtLeast(version, minimum) {
  for (let index = 0; index < minimum.length; index += 1) {
    const actual = version[index] ?? 0;
    const required = minimum[index] ?? 0;
    if (actual !== required) return actual > required;
  }
  return true;
}

/**
 * Explains what is wrong with the Docker setup, or returns null when it is usable.
 * @param {{ status: number | null, stdout: string, error?: Error | undefined }} result of `docker compose version`
 * @returns {string | null}
 */
export function composeProblem(result) {
  if (result.error) {
    return 'Docker is not installed or not on PATH. Install Docker Desktop (or another Docker engine with Compose v2) and try again.';
  }
  if (result.status !== 0) return 'Docker Compose v2 is not available ("docker compose version" failed).';
  const version = parseComposeVersion(result.stdout);
  if (!version) return `Could not read the Docker Compose version from: ${result.stdout.trim()}`;
  if (!isAtLeast(version, MIN_COMPOSE_VERSION)) {
    return `Docker Compose ${version.join('.')} is too old; ${MIN_COMPOSE_VERSION.join('.')} or newer is required.`;
  }
  return null;
}

/** Exits with a clear message when Docker or Compose is missing, too old, or not running. */
export function assertComposeAvailable() {
  const version = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
  const problem = composeProblem({
    status: version.status,
    stdout: version.stdout ?? '',
    error: version.error,
  });
  if (problem) {
    console.error(problem);
    process.exit(1);
  }
  const server = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' });
  if (server.status !== 0) {
    console.error('The Docker daemon is not running. Start Docker and try again.');
    process.exit(1);
  }
}

/** Environment variables that make generated files belong to the current user on Linux. */
export function ownerEnv() {
  if (typeof process.getuid !== 'function' || typeof process.getgid !== 'function') return {};
  return { HOST_UID: String(process.getuid()), HOST_GID: String(process.getgid()) };
}

/**
 * Runs `docker compose` for the test environment. SUITE_GENERATED_DIR tells the compose file where the keys live.
 * @param {string[]} args
 * @param {{ quiet?: boolean, env?: Record<string, string> }} [options] quiet captures output instead of printing it
 */
export function compose(args, { quiet = false, env = {} } = {}) {
  return spawnSync(
    'docker',
    ['compose', '--project-directory', ENV_DIR, '-f', path.join(ENV_DIR, 'docker-compose.yml'), ...args],
    {
      cwd: ENV_DIR,
      encoding: 'utf8',
      stdio: quiet ? 'pipe' : 'inherit',
      env: { ...process.env, SUITE_GENERATED_DIR: GENERATED_DIR, ...env },
    },
  );
}

/**
 * Throws when a compose command failed, so callers holding the lock still release it.
 * @param {{ status: number | null }} result
 * @param {string} what
 */
export function ensureSuccess(result, what) {
  if (result.status !== 0) throw new Error(`${what} failed with exit code ${result.status ?? 'unknown'}.`);
}
