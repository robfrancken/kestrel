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

  async function refresh(core: CoreClient): Promise<void> {
    const list = await core.connections.list();
    connections.value = list.connections;
    groups.value = list.groups;
  }

  /** Keeps state current from `connection.state`; returns the unsubscribe function. */
  function listen(core: CoreClient): () => void {
    return core.on('connection.state', ({ connectionId, state, error }) => {
      states.value = { ...states.value, [connectionId]: { state, error } };
    });
  }

  /** Call with the result of connections.save. */
  function upsert(config: ConnectionConfig): void {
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
