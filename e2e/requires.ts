import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

import { bastionEndpoint, databaseEndpoint, sshKeyFile } from './seed/connections';
import { testEnv } from './seed/test-env';

// What a spec needs from the machine (WP 2.9 item 4). A spec declares `test.use({ requires: ['postgres', 'ssh'] })`
// and is skipped, with the reason, where that isn't available: Linux runs everything against the Docker
// environment; macOS and Windows have SQLite plus natively installed Postgres and MySQL. `php-app` is the Docker
// environment's PHP container (run-code design §7), which the code applet's runs reach over SSH: a local php may be a
// containerised wrapper that can't run the runner's scripts, so the e2e never depends on one. `php-local` is the
// exception the sites applet needs (local sites design §12): a real PHP 8.1 or later on this machine that serves on
// its loopback, not a script that runs PHP in a container (Lerd's, Sail's, docker or podman). `server-lab` is the Docker
// environment's Ubuntu server for the deploy applet's Server page (deploy Phase 2 plan PR 17): nginx, PHP-FPM,
// Supervisor and cron, with passwordless sudo.

export const REQUIREMENTS = [
  'sqlite',
  'postgres',
  'mysql',
  'mariadb',
  'ssh',
  'php-app',
  'php-local',
  'server-lab',
  // WP 5.19 (Q15): a kind cluster for the Kubernetes tunnel's spec, detected by `kind version`.
  'kind',
] as const;
export type Requirement = (typeof REQUIREMENTS)[number];

/** The reason to skip, or null when every requirement is available. */
export function unmetRequirements(
  needs: readonly Requirement[],
  available: ReadonlySet<Requirement>,
): string | null {
  const missing = needs.filter((need) => !available.has(need));
  if (missing.length === 0) return null;
  const verb = missing.length === 1 ? 'is' : 'are';
  return `Needs ${missing.join(', ')}, which ${verb} not available here (see e2e/README.md).`;
}

/**
 * Requirements listed in E2E_REQUIRE (`postgres,ssh`) must be met: CI sets it where they're installed, so a broken
 * environment fails the run instead of skipping specs. Returns the error message, or null.
 */
export function enforcedRequirements(
  needs: readonly Requirement[],
  available: ReadonlySet<Requirement>,
  required: readonly string[],
): string | null {
  const missing = needs.filter((need) => !available.has(need) && required.includes(need));
  return missing.length === 0
    ? null
    : `E2E_REQUIRE lists ${missing.join(', ')}, but this machine doesn't offer it: check the test environment.`;
}

export function requiredFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  return (env['E2E_REQUIRE'] ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function reachable(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function engineAvailable(engine: 'postgres' | 'mysql' | 'mariadb'): Promise<boolean> {
  const endpoint = await databaseEndpoint(engine);
  return endpoint !== null && (await reachable(endpoint.host, endpoint.port));
}

/** The test environment's PHP container (run-code design §7): its SSH endpoint and the app's folder in it. */
export async function phpAppEndpoint(): Promise<{ host: string; port: number; appPath: string }> {
  const { PHP_APP } = await testEnv();
  return { host: PHP_APP.host, port: PHP_APP.port, appPath: PHP_APP.appPath };
}

export async function serverLabEndpoint(): Promise<{ host: string; port: number }> {
  const { SERVER_LAB } = await testEnv();
  return { host: SERVER_LAB.host, port: SERVER_LAB.port };
}

/** A script that runs PHP somewhere else: its first 4 KB start with `#!` (or it is a .bat/.cmd) and name a container. */
function isWrapper(binary: string): boolean {
  let fd: number | null = null;
  try {
    fd = openSync(binary, 'r');
    const head = Buffer.alloc(4096);
    const text = head.subarray(0, readSync(fd, head, 0, head.length, 0)).toString('latin1');
    const script = text.startsWith('#!') || /\.(bat|cmd)$/i.test(binary);
    return script && /\b(lerd|sail|docker|podman)\b/.test(text);
  } catch {
    return true;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** PHP_VERSION of a binary, or null when it doesn't run within 5 s. */
function phpVersion(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, ['-r', 'echo PHP_VERSION;'], { timeout: 5000 }, (error, stdout) =>
      resolve(error ? null : stdout.trim()),
    );
  });
}

/** The first PHP 8.1 or later found on PATH or in the usual places that isn't a wrapper; null when there is none. */
export async function localPhp(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const names = process.platform === 'win32' ? ['php.exe'] : ['php'];
  const folders = [
    ...(env['PATH'] ?? '').split(path.delimiter).filter(Boolean),
    ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']),
  ];
  const seen = new Set<string>();
  for (const folder of folders)
    for (const name of names) {
      const binary = path.join(folder, name);
      if (seen.has(binary) || !existsSync(binary) || isWrapper(binary)) continue;
      seen.add(binary);
      const [major = 0, minor = 0] = ((await phpVersion(binary)) ?? '').split('.').map(Number);
      if (major > 8 || (major === 8 && minor >= 1)) return binary;
    }
  return null;
}

/**
 * Probes the machine once per worker: SQLite always, databases, the first bastion, the PHP container and server-lab
 * by a TCP connect, and a local PHP by running it.
 */
/** Whether `kind version` runs here (WP 5.19's kind cluster). */
function kindAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile('kind', ['version'], { timeout: 10_000 }, (error) => resolve(error === null));
  });
}

export async function detectAvailable(): Promise<Requirement[]> {
  const bastion = await bastionEndpoint();
  const php = await phpAppEndpoint();
  const lab = await serverLabEndpoint();
  const key = existsSync(await sshKeyFile());
  const [postgres, mysql, mariadb, ssh, phpApp, phpLocal, serverLab, kind] = await Promise.all([
    engineAvailable('postgres'),
    engineAvailable('mysql'),
    engineAvailable('mariadb'),
    key ? reachable(bastion.host, bastion.port) : Promise.resolve(false),
    key ? reachable(php.host, php.port) : Promise.resolve(false),
    localPhp().then((binary) => binary !== null),
    key ? reachable(lab.host, lab.port) : Promise.resolve(false),
    kindAvailable(),
  ]);
  const flags: Record<Requirement, boolean> = {
    sqlite: true,
    postgres,
    mysql,
    mariadb,
    ssh,
    'php-app': phpApp,
    'php-local': phpLocal,
    'server-lab': serverLab,
    kind,
  };
  return REQUIREMENTS.filter((requirement) => flags[requirement]);
}
