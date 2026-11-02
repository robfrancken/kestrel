import {
  SYNC_SCOPES,
  suiteError,
  type SyncItem,
  type SyncScope,
  type SyncSecretsMode,
  type SyncStatus,
  type SyncTarget,
} from '@suite/contracts';

import { CONNECTION_IDS } from '../fixtures/connections';
import type { MockState } from './state';

// sync.* emulated (WP 5.20, 2.47.0): the target, scopes, secrets mode and passphrase as the core holds them, and the
// review list. The mock reads and writes no folder: a run only moves lastSyncAt. It has no directory dialog, so every
// absolute folder counts as chosen. It runs no git: a git target says its remote is MOCK_GIT_REMOTE on branch main
// (WP 5.20 PR 8, so the section's git sentence shows a host).

/** The remote host a git target reports on the mock. */
export const MOCK_GIT_REMOTE = 'github.com';

/** The passphrase the `sync` scenario's folder was sealed with; any other fails its verifier. */
export const MOCK_SYNC_PASSPHRASE = 'correct horse battery staple';

interface SyncState {
  target: SyncTarget | null;
  scopes: SyncScope[];
  secrets: SyncSecretsMode;
  /** The folder's verifier: the passphrase that opens it, once one was set. Never returned. */
  verifier: string | null;
  /** This computer has the passphrase. */
  hasPassphrase: boolean;
  lastSyncAt: string | null;
  items: SyncItem[];
}

const MACHINE = { id: '0191f0a0-0000-7000-8000-00000000f5c1', label: 'MacBook Pro' };
const states = new WeakMap<MockState, SyncState>();

function stateOf(mock: MockState): SyncState {
  let state = states.get(mock);
  if (!state) {
    state = mock.scenario.sync ? seeded(mock) : off();
    states.set(mock, state);
  }
  return state;
}

const off = (): SyncState => ({
  target: null,
  scopes: [...SYNC_SCOPES],
  secrets: 'exclude',
  verifier: null,
  hasPassphrase: false,
  lastSyncAt: null,
  items: [],
});

/** The `sync` scenario: on to a folder, secrets encrypted, one conflict and two holds from the other computer. */
function seeded(mock: MockState): SyncState {
  const at = mock.iso();
  const other = { modifiedAt: at, machine: 'Work iMac', deleted: false };
  const here = { modifiedAt: at, machine: MACHINE.label, deleted: false };
  return {
    target: { kind: 'folder', path: '/Users/dev/Dropbox/Sync' },
    scopes: [...SYNC_SCOPES],
    secrets: 'encrypt',
    verifier: MOCK_SYNC_PASSPHRASE,
    hasPassphrase: true,
    lastSyncAt: at,
    items: [
      {
        id: 'sync-item-conflict',
        type: 'conflict',
        entity: { kind: 'connection', id: CONNECTION_IDS.prodEu, name: 'prod-eu' },
        reasons: [],
        local: here,
        remote: other,
        changes: [{ field: 'database', local: 'shop', remote: 'shop_archive' }],
        at,
      },
      {
        id: 'sync-item-endpoint',
        type: 'held',
        entity: { kind: 'connection', id: CONNECTION_IDS.stagingShop, name: 'staging-shop' },
        reasons: ['endpointWithSecret'],
        local: here,
        remote: other,
        changes: [{ field: 'host', local: 'staging-db.example.com', remote: 'staging-db2.example.com' }],
        at,
      },
      {
        id: 'sync-item-runs-code',
        type: 'held',
        entity: { kind: 'connection', id: CONNECTION_IDS.localSqlite, name: 'local.sqlite' },
        reasons: ['runsCode'],
        local: here,
        remote: other,
        changes: [{ field: 'startupSql', local: null, remote: 'PRAGMA foreign_keys = ON;' }],
        at,
      },
    ],
  };
}

export function syncStatus(mock: MockState): SyncStatus {
  const state = stateOf(mock);
  const on = state.target !== null;
  return {
    state: !on ? 'off' : state.secrets === 'encrypt' && !state.hasPassphrase ? 'needsPassphrase' : 'idle',
    target: state.target,
    scopes: [...state.scopes],
    secrets: state.secrets,
    hasPassphrase: state.hasPassphrase,
    passphraseSaved: state.hasPassphrase,
    machine: on ? { ...MACHINE } : null,
    lastSyncAt: state.lastSyncAt,
    error: null,
    skipped: 0,
    items: {
      conflicts: state.items.filter((item) => item.type === 'conflict').length,
      held: state.items.filter((item) => item.type === 'held').length,
    },
    git:
      state.target?.kind === 'git' ? { remoteHost: MOCK_GIT_REMOTE, branch: 'main', upstream: true } : null,
  };
}

function changed(mock: MockState): SyncStatus {
  const status = syncStatus(mock);
  mock.events.broadcast('sync.changed', status);
  return status;
}

export function configureSync(
  mock: MockState,
  { target, scopes, secrets }: { target: SyncTarget; scopes: SyncScope[]; secrets: SyncSecretsMode },
): SyncStatus {
  const state = stateOf(mock);
  // Another folder has its own verifier, or none yet: the old folder's passphrase doesn't carry over.
  if (state.target?.path !== target.path) state.verifier = null;
  Object.assign(state, { target, scopes: [...scopes], secrets, lastSyncAt: mock.iso() });
  return changed(mock);
}

export function disableSync(mock: MockState): SyncStatus {
  const state = stateOf(mock);
  Object.assign(state, { target: null, lastSyncAt: null, items: [] });
  return changed(mock);
}

export function syncNow(mock: MockState): SyncStatus {
  const state = stateOf(mock);
  if (state.target === null) throw suiteError('UNSUPPORTED', 'Sync is off.');
  state.lastSyncAt = mock.iso();
  return changed(mock);
}

const invalid = (reason: string, message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

/**
 * As the core: a folder with a verifier takes only the passphrase that opens it; `replace` seals the folder with a new
 * one, and needs the current one here first. Nothing changes when it refuses.
 */
export function setSyncPassphrase(
  mock: MockState,
  { passphrase, replace }: { passphrase: string | null; replace?: boolean | undefined },
): SyncStatus {
  const state = stateOf(mock);
  if (passphrase === null) {
    state.hasPassphrase = false;
    return changed(mock);
  }
  if (replace) {
    if (!state.hasPassphrase)
      throw invalid('passphraseUnknown', 'Enter the current passphrase before replacing it.');
    state.verifier = passphrase;
  } else if (state.verifier !== null && passphrase !== state.verifier) {
    throw invalid('wrongPassphrase', "That passphrase doesn't open the sync folder.");
  } else {
    state.verifier = passphrase;
  }
  state.hasPassphrase = true;
  return changed(mock);
}

export const syncItems = (mock: MockState): { items: SyncItem[] } => ({ items: [...stateOf(mock).items] });

/** Applies or keeps each item; the mock has no folder, so either way the item leaves the list. */
export function resolveSyncItems(mock: MockState, { itemIds }: { itemIds: string[] }): SyncStatus {
  const state = stateOf(mock);
  const unknown = itemIds.find((id) => !state.items.some((item) => item.id === id));
  if (unknown !== undefined) throw suiteError('NOT_FOUND', 'That sync item is no longer in the list.');
  state.items = state.items.filter((item) => !itemIds.includes(item.id));
  return changed(mock);
}
