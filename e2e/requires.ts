import { existsSync } from 'node:fs';
import { connect } from 'node:net';

import { bastionEndpoint, databaseEndpoint, sshKeyFile } from './seed/connections';
import { testEnv } from './seed/test-env';

// What a spec needs from the machine (WP 2.9 item 4). A spec declares `test.use({ requires: ['postgres', 'ssh'] })`
// and is skipped, with the reason, where that isn't available: Linux runs everything against the Docker
// environment; macOS and Windows have SQLite plus natively installed Postgres and MySQL. `php-app` is the Docker
// environment's PHP container (run-code design §7), which the code applet's runs reach over SSH: a local php may be a
// containerised wrapper that can't run the runner's scripts, so the e2e never depends on one.

export const REQUIREMENTS = ['sqlite', 'postgres', 'mysql', 'mariadb', 'ssh', 'php-app'] as const;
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

/**
 * Probes the machine once per worker: SQLite always, databases, the first bastion and the PHP container by a TCP
 * connect.
 */
export async function detectAvailable(): Promise<Requirement[]> {
  const bastion = await bastionEndpoint();
  const php = await phpAppEndpoint();
  const key = existsSync(await sshKeyFile());
  const [postgres, mysql, mariadb, ssh, phpApp] = await Promise.all([
    engineAvailable('postgres'),
    engineAvailable('mysql'),
    engineAvailable('mariadb'),
    key ? reachable(bastion.host, bastion.port) : Promise.resolve(false),
    key ? reachable(php.host, php.port) : Promise.resolve(false),
  ]);
  const flags: Record<Requirement, boolean> = {
    sqlite: true,
    postgres,
    mysql,
    mariadb,
    ssh,
    'php-app': phpApp,
  };
  return REQUIREMENTS.filter((requirement) => flags[requirement]);
}
