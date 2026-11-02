import { defineHandlers } from '../server/handlers';
import { syncOf } from '../sync';

// sync.* (WP 5.20, 2.47.0, 02 §5.ax): settings and connection sync through a folder (a git repository arrives with
// PR 7). The service (sync/service.ts) holds the configuration, the passphrase's key and the schedule; the passphrase
// param is write-only, and the core logger redacts it by name (SECRET_NAME_PATTERN).

export default defineHandlers({
  'sync.status': (_params, { services }) => syncOf(services).status(),
  'sync.configure': (params, { services }) => syncOf(services).configure(params),
  'sync.disable': (_params, { services }) => syncOf(services).disable(),
  'sync.now': (_params, { services }) => syncOf(services).now(),
  'sync.setPassphrase': ({ passphrase, replace }, { services }) =>
    syncOf(services).setPassphrase(passphrase, replace === true),
  'sync.items': (_params, { services }) => ({ items: syncOf(services).items() }),
  'sync.resolve': ({ itemIds, keep }, { services }) => syncOf(services).resolve(itemIds, keep),
});
