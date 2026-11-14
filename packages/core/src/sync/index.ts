import type { SyncEntityKind } from '@suite/contracts';

import { savedGrantsOf } from '../files';
import { removeTargetLinks } from '../projects/service';
import { egressOf, forgetEndpoint, runtimeInternals } from '../runtime/internals';
import { validateRunnable } from '../runtime/runnable';
import type { RuntimeSecretBroker } from '../runtime/secrets';
import type { CoreServices } from '../services';
import type { AppStore } from '../store/types';
import { createSyncGuard } from './guards';
import { loadSyncSecrets } from './secrets';
import { createSyncService, type SyncService } from './service';

// The core's one sync service (WP 5.20 PR 6), per store, wired to the core: main's secret store for the passphrase,
// the saved-path grants for the folder, connections.save's checks, and the cleanup the connection handlers do. A synced
// endpoint change ends the old endpoint's egress rules, and a synced deletion closes the connection everywhere, ends
// its rules and drops its Project links, as connections.delete does (review of #508, item 4).

const services = new WeakMap<AppStore, SyncService>();

type SyncServices = Pick<
  CoreServices,
  'store' | 'events' | 'logger' | 'paths' | 'main' | 'drivers' | 'connections' | 'secrets'
>;

/**
 * Whether an engine's driver asks for a password (its `password` field), so an endpoint change would send the one the
 * user types to the new host (review of #515, item 4). An engine with no driver here counts as asking.
 */
export function needsPasswordOf(drivers: CoreServices['drivers']): (engine: string) => boolean {
  return (engine) => {
    try {
      return drivers.get(engine).info.fields.some((field) => field.key === 'password');
    } catch {
      return true;
    }
  };
}

/**
 * The `options` keys each engine's driver declares as files: its fields `options.<key>` of kind `file`, without the
 * prefix, as connections store them (briefs/sync-plan.md, "For PR 6").
 */
export function fileOptionsOf(drivers: CoreServices['drivers']): (engine: string) => ReadonlySet<string> {
  return (engine) => {
    try {
      return new Set(
        drivers
          .get(engine)
          .info.fields.flatMap((field) =>
            field.kind === 'file' && field.key.startsWith('options.')
              ? [field.key.slice('options.'.length)]
              : [],
          ),
      );
    } catch {
      return new Set();
    }
  };
}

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
    // The runtime's broker has the non-prompting read; hand-built test services may not.
    const broker = core.secrets as CoreServices['secrets'] & Partial<Pick<RuntimeSecretBroker, 'peekStored'>>;
    const keyring = () => secrets.status();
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
      dataDir: core.paths.dataDir,
      // A git target's fetch and push: git connects itself, so the gate lists the host it can't enforce.
      egress: egressOf(core),
      fileOptions: fileOptionsOf(core.drivers),
      validateConnection: (draft) => validateRunnable(core, draft),
      ...syncCleanup(core),
      // PR 5's holds and secrets, loaded once per run (main decrypts what the keyring holds).
      async runHooks(key) {
        const sealed = await loadSyncSecrets({
          store: core.store,
          broker: {
            peekStored: (id, secret) => broker.peekStored?.(id, secret) ?? Promise.resolve(null),
            encrypt: (plaintext) => core.secrets.encrypt(plaintext),
            status: keyring,
          },
          key,
          logger: core.logger,
        });
        return {
          secretsMac: sealed.secretsMac,
          sealSecrets: sealed.sealSecrets,
          importSecrets: sealed.importSecrets,
          guard: createSyncGuard({
            store: core.store,
            replaces: sealed.replaces,
            needsPassword: needsPasswordOf(core.drivers),
          }),
        };
      },
    });
    services.set(core.store, service);
  }
  return service;
}
