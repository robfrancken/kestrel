import {
  toSuiteError,
  type AiAccess,
  type AiProvider,
  type AiProviderDraft,
  type AiStatus,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { onScopeDispose, shallowRef } from 'vue';

import { useConnectionGroups } from '#app/shared/composables/connection-groups';

// Settings → AI's data (WP 5.16 plan §3.8): ai.status and its changes, and each connection's opt-in with the
// connections, Projects and policies it is shown with. The core holds all of it, never settings, and checks it again
// on every call. A key goes to the core once, in `setKey`, and never comes back: a provider says only `hasKey`.

export function useAiSettings(core: CoreClient) {
  const status = shallowRef<AiStatus | null>(null);
  const error = shallowRef<SuiteError | null>(null);
  const connections = useConnectionGroups<AiAccess>(
    core,
    () => core.ai.access.list(),
    (cause) => (error.value = cause),
  );

  async function load(): Promise<void> {
    try {
      const [current] = await Promise.all([core.ai.status(), connections.load()]);
      status.value = current;
      error.value = null;
    } catch (cause) {
      error.value = toSuiteError(cause);
    }
  }

  // Also sent when a connection's access changes.
  const off = core.on('ai.changed', (next) => {
    status.value = next;
    connections.reload();
  });
  onScopeDispose(off);

  const refresh = async (): Promise<void> => {
    status.value = await core.ai.status();
  };

  async function setEnabled(enabled: boolean): Promise<void> {
    status.value = await core.ai.setEnabled({ enabled });
  }

  /**
   * Saves a provider, then its key when one was typed. Changing the kind or the base URL clears a saved key in the
   * core. INVALID_INPUT `insecureUrl` is thrown.
   */
  async function saveProvider(draft: AiProviderDraft, key: string | null): Promise<AiProvider> {
    let saved = await core.ai.providers.save({ provider: draft });
    if (key !== null) saved = await core.ai.providers.setKey({ id: saved.id, key });
    await refresh();
    return saved;
  }

  /** null removes the key. */
  async function setKey(id: string, key: string | null): Promise<AiProvider> {
    const saved = await core.ai.providers.setKey({ id, key });
    await refresh();
    return saved;
  }

  async function removeProvider(id: string): Promise<void> {
    await core.ai.providers.remove({ id });
    await refresh();
  }

  async function setDefault(id: string): Promise<void> {
    status.value = await core.ai.providers.setDefault({ id });
  }

  /** Off answers null and removes the row; INVALID_INPUT `nameMismatch` is thrown. */
  async function setAccess(params: {
    connectionId: string;
    enabled: boolean;
    confirmName?: string;
  }): Promise<void> {
    connections.setAccess(params.connectionId, await core.ai.access.set(params));
  }

  return {
    status,
    error,
    groups: connections.groups,
    load,
    setEnabled,
    saveProvider,
    setKey,
    removeProvider,
    setDefault,
    setAccess,
    testProvider: (id: string) => core.ai.providers.test({ id }),
    models: async (id: string): Promise<string[]> => (await core.ai.providers.models({ id })).models,
  };
}

export type AiSettings = ReturnType<typeof useAiSettings>;
