import type { SyncEntityKind } from '@suite/contracts';

import { savedGrantsOf } from '../files';
import { removeTargetLinks } from '../projects/service';
import { egressOf, forgetEndpoint, runtimeInternals } from '../runtime/internals';
import { validateRunnable } from '../runtime/runnable';
import type { CoreServices } from '../services';
import type { AppStore } from '../store/types';
import { createSyncService, fileOptionsOf, type SyncService } from './service';

// The core's one sync service (WP 5.20 PR 6), per store, wired to the core: main's secret store for the passphrase,
// the saved-path grants for the folder, connections.save's checks, and the cleanup the connection handlers do. A synced
// endpoint change ends the old endpoint's egress rules, and a synced deletion closes the connection everywhere, ends
// its rules and drops its Project links, as connections.delete does (review of #508, item 4).

const services = new WeakMap<AppStore, SyncService>();

type SyncServices = Pick<
  CoreServices,
  'store' | 'events' | 'logger' | 'paths' | 'main' | 'drivers' | 'connections'
>;

/** What sync's writes do after them, as the connection handlers do after theirs. */
export function syncCleanup(core: SyncServices): {
  onEndpointChanged: (id: string) => void;
  onDeleted: (kind: SyncEntityKind, id: string) => Promise<void>;
} {
  return {
    onEndpointChanged: (id) => forgetEndpoint(core, id),
    async onDeleted(kind, id) {
      if (kind !== 'connection') return;
      if (egressOf(core)) await runtimeInternals(core).connections.closeEverywhere(id);
      forgetEndpoint(core, id);
      removeTargetLinks(core, 'database', 'connection', id);
    },
  };
}

export function syncOf(core: SyncServices): SyncService {
  let service = services.get(core.store);
  if (service === undefined) {
    const secrets = core.main.main.secrets;
    service = createSyncService({
      store: core.store,
      events: core.events,
      logger: core.logger,
      grants: savedGrantsOf(core),
      secrets: {
        status: () => secrets.status(),
        encrypt: async (plaintext) => {
          const [{ ciphertext }, { backend }] = await Promise.all([
            secrets.encrypt({ plaintext }),
            secrets.status(),
          ]);
          return { ciphertext, backend };
        },
        decrypt: async (ciphertext) => (await secrets.decrypt({ ciphertext })).plaintext,
      },
      fileOptions: fileOptionsOf(core.drivers),
      validateConnection: (draft) => validateRunnable(core, draft),
      ...syncCleanup(core),
    });
    services.set(core.store, service);
  }
  return service;
}
