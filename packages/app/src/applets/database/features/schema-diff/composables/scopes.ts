import type { ConnectionConfig, EngineId } from '@suite/contracts';

import type { CoreClient } from '#app/shell/types';

import { useConnectionsStore } from '#app/shell/stores/connections';

// The scopes a Schema diff compares (WP 5.12 §2.7, Q3): connections of one engine family (MySQL and MariaDB are one,
// as the core decides), and a source connection opened for its pickers without leaving the target's tab set.

const FAMILIES: Record<string, string> = { mariadb: 'mysql' };

export const sameFamily = (a: EngineId, b: EngineId): boolean => (FAMILIES[a] ?? a) === (FAMILIES[b] ?? b);

/** The connections a target of `engine` can be compared with, in their saved order. */
export const sourceCandidates = (
  connections: readonly ConnectionConfig[],
  engine: EngineId,
): ConnectionConfig[] => connections.filter((c) => sameFamily(c.engine, engine));

/**
 * Opens a connection for this window unless it is open, without making it the active one: the source's pickers need
 * its databases and schemas, and the user stays in the target's tab set.
 */
export async function openQuietly(core: CoreClient, connectionId: string): Promise<void> {
  const connections = useConnectionsStore();
  if (connections.infos[connectionId]) return;
  connections.opened(await core.connections.open({ id: connectionId }));
}
