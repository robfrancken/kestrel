import type { EngineId } from '@suite/contracts';

import { useConnectionsStore } from '#app/shell/stores/connections';

// The connection a dialog works on, as the shell's connections store knows it.

export interface ConnectionTarget {
  connectionId: string;
  name: string;
  engine: EngineId | null;
  database: string | null;
}

/** `database`, when given, is the one to work on; else the connection's current database. */
export function connectionTarget(connectionId: string, database?: string | null): ConnectionTarget {
  const store = useConnectionsStore();
  const config = store.byId(connectionId);
  const info = store.infos[connectionId];
  return {
    connectionId,
    name: config?.name ?? connectionId,
    engine: info?.engine ?? config?.engine ?? null,
    database: database ?? info?.currentDatabase ?? config?.database ?? null,
  };
}
