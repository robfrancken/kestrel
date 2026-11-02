import type {
  ConnectionConfig,
  ConnectionGroup,
  ConnectionInfo,
  ConnectionState,
  SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';

import { useWorkspaceStore } from './workspace';

// A read model of saved connections and their live state (spec 03 §6), fed by connections.list, connection.state
// events, and what features report after connections.save and connections.open.

export const useConnectionsStore = defineStore('connections', () => {
  const connections = shallowRef<ConnectionConfig[]>([]);
  const groups = shallowRef<ConnectionGroup[]>([]);
  const states = ref<Record<string, { state: ConnectionState; error: SuiteError | null }>>({});
  const infos = shallowRef<Record<string, ConnectionInfo>>({});

  const byId = (id: string | null): ConnectionConfig | null =>
    connections.value.find((c) => c.id === id) ?? null;
  const active = computed(() => byId(useWorkspaceStore().activeConnectionId));
  const activeInfo = computed(() => {
    const id = useWorkspaceStore().activeConnectionId;
    return id === null ? null : (infos.value[id] ?? null);
  });

  let refreshes = 0;
  /**
   * Loads the list; of overlapping loads, the last one asked for wins, and an upsert wins over a load already on its
   * way (review of #496).
   */
  async function refresh(core: CoreClient): Promise<void> {
    const turn = ++refreshes;
    const list = await core.connections.list();
    if (turn !== refreshes) return;
    connections.value = list.connections;
    groups.value = list.groups;
  }

  /**
   * Keeps state current from `connection.state`, and the list from `connections.changed` (WP 5.20: another window, an
   * import or sync changed connections or groups); returns the unsubscribe function.
   */
  function listen(core: CoreClient): () => void {
    const offState = core.on('connection.state', ({ connectionId, state, error }) => {
      states.value = { ...states.value, [connectionId]: { state, error } };
    });
    // A reload that fails (the core restarting) keeps the list as it was; the next change reloads again.
    const offChanged = core.on('connections.changed', () => void refresh(core).catch(() => undefined));
    return () => {
      offState();
      offChanged();
    };
  }

  /** Call with the result of connections.save. */
  function upsert(config: ConnectionConfig): void {
    refreshes++;
    const rest = connections.value.filter((c) => c.id !== config.id);
    connections.value = [...rest, config].sort((a, b) => a.order - b.order);
  }

  /** Call with the result of connections.open. */
  function opened(info: ConnectionInfo): void {
    infos.value = { ...infos.value, [info.connectionId]: info };
    states.value = { ...states.value, [info.connectionId]: { state: 'ready', error: null } };
  }

  /** Call once this window has closed a connection: its info goes, so opening it again asks the core. */
  function closed(connectionId: string): void {
    const rest = { ...infos.value };
    delete rest[connectionId];
    infos.value = rest;
    states.value = { ...states.value, [connectionId]: { state: 'closed', error: null } };
  }

  return {
    connections,
    groups,
    states,
    infos,
    active,
    activeInfo,
    byId,
    refresh,
    listen,
    upsert,
    opened,
    closed,
  };
});
