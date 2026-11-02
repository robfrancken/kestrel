import {
  toSuiteError,
  type SuiteError,
  type SyncItem,
  type SyncScope,
  type SyncSecretsMode,
  type SyncStatus,
  type SyncTarget,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { onScopeDispose, shallowRef } from 'vue';

// Sync's status and review list (WP 5.20 plan §3.9), from sync.status and sync.items, kept current by sync.changed.
// The core holds the target, scopes, secrets mode and passphrase; every change goes through it, and the status it
// answers with replaces the one shown. The passphrase is never read back: the status says only whether one is set.

export function useSync(core: CoreClient) {
  const status = shallowRef<SyncStatus | null>(null);
  const items = shallowRef<readonly SyncItem[]>([]);
  const error = shallowRef<SuiteError | null>(null);
  /** A run this window asked for is under way. */
  const running = shallowRef(false);

  let loads = 0;
  async function reloadItems(): Promise<void> {
    const turn = ++loads;
    const { items: next } = await core.sync.items();
    if (turn === loads) items.value = next;
  }

  async function load(): Promise<void> {
    try {
      const [current] = await Promise.all([core.sync.status(), reloadItems()]);
      status.value = current;
      error.value = null;
    } catch (cause) {
      error.value = toSuiteError(cause);
    }
  }

  const off = core.on('sync.changed', (next) => {
    status.value = next;
    void reloadItems().catch(() => undefined);
  });
  onScopeDispose(off);

  /** Shows the status the core answered with, and the review list it now holds. */
  async function apply(change: Promise<SyncStatus>): Promise<SyncStatus> {
    const next = await change;
    status.value = next;
    await reloadItems();
    return next;
  }

  const configure = (target: SyncTarget, scopes: SyncScope[], secrets: SyncSecretsMode) =>
    apply(core.sync.configure({ target, scopes, secrets }));

  /** Changes what syncs or the secrets mode, keeping the target. */
  function reconfigure(change: { scopes?: SyncScope[]; secrets?: SyncSecretsMode }): Promise<SyncStatus> {
    const current = status.value;
    if (!current?.target) return Promise.reject(new Error('Sync is off'));
    return configure(current.target, change.scopes ?? current.scopes, change.secrets ?? current.secrets);
  }

  async function now(): Promise<void> {
    running.value = true;
    try {
      await apply(core.sync.now());
    } finally {
      running.value = false;
    }
  }

  return {
    status,
    items,
    error,
    running,
    load,
    configure,
    reconfigure,
    now,
    disable: () => apply(core.sync.disable()),
    setPassphrase: (passphrase: string | null, replace?: boolean) =>
      apply(core.sync.setPassphrase(replace ? { passphrase, replace } : { passphrase })),
    resolve: (itemIds: string[], keep: 'local' | 'remote') => apply(core.sync.resolve({ itemIds, keep })),
  };
}

export type SyncModel = ReturnType<typeof useSync>;
