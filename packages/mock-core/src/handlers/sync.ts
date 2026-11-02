import { defineMockHandlers } from '../runtime/define';
import {
  configureSync,
  disableSync,
  resolveSyncItems,
  setSyncPassphrase,
  syncItems,
  syncNow,
  syncStatus,
} from '../runtime/sync';

// sync.* (WP 5.20, 2.47.0): the target, scopes and secrets mode, the passphrase, a run and the review list.

export default defineMockHandlers({
  'sync.status': (_params, { mock }) => syncStatus(mock),
  'sync.configure': (params, { mock }) => configureSync(mock, params),
  'sync.disable': (_params, { mock }) => disableSync(mock),
  'sync.now': (_params, { mock }) => syncNow(mock),
  'sync.setPassphrase': (params, { mock }) => setSyncPassphrase(mock, params),
  'sync.items': (_params, { mock }) => syncItems(mock),
  'sync.resolve': (params, { mock }) => resolveSyncItems(mock, params),
});
