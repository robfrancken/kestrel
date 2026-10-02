import type { CoreServer } from '@freetable/rpc';

import type { EventBus } from '../services';

/** The event bus over the RPC server (spec 02 §4.4). Events sent before the server exists are dropped. */
export function createEventBus(server: () => CoreServer | null): EventBus {
  return {
    broadcast: (event, payload) => server()?.broadcast(event, payload),
    toOrigin: (origin, event, payload) => server()?.toOrigin(origin, event, payload),
  };
}
