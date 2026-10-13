import type { EngineId } from '@suite/contracts';

import { useConnectionsStore } from '../../../../../shell/stores/connections';

// The connection a dialog works on, as the shell's connections store knows it.

export interface ConnectionTarget {
  connectionId: string;
  name: string;
  engine: EngineId | null;
  database: string | null;
}

export function connectionTarget(connectionId: string): ConnectionTarget {
  const store = useConnectionsStore();
  const config = store.byId(connectionId);
  const info = store.infos[connectionId];
  return {
    connectionId,
    name: config?.name ?? connectionId,
    engine: info?.engine ?? config?.engine ?? null,
    database: info?.currentDatabase ?? config?.database ?? null,
  };
}
