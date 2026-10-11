import { existsSync } from 'node:fs';
import { connect } from 'node:net';

import { bastionEndpoint, databaseEndpoint, sshKeyFile } from './seed/connections';

// What a spec needs from the machine (WP 2.9 item 4). A spec declares `test.use({ requires: ['postgres', 'ssh'] })`
// and is skipped, with the reason, where that isn't available: Linux runs everything against the Docker
// environment; macOS and Windows have SQLite plus natively installed Postgres and MySQL.

export const REQUIREMENTS = ['sqlite', 'postgres', 'mysql', 'mariadb', 'ssh'] as const;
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

/** Probes the machine once per worker: SQLite always, databases and the first bastion by a TCP connect. */
export async function detectAvailable(): Promise<Requirement[]> {
  const bastion = await bastionEndpoint();
  const [postgres, mysql, mariadb, ssh] = await Promise.all([
    engineAvailable('postgres'),
    engineAvailable('mysql'),
    engineAvailable('mariadb'),
    existsSync(await sshKeyFile()) ? reachable(bastion.host, bastion.port) : Promise.resolve(false),
  ]);
  const flags: Record<Requirement, boolean> = { sqlite: true, postgres, mysql, mariadb, ssh };
  return REQUIREMENTS.filter((requirement) => flags[requirement]);
}
