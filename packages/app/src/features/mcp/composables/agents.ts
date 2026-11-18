import {
  toSuiteError,
  type McpAccess,
  type McpActivity,
  type McpSnippet,
  type McpSource,
  type McpStatus,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { onScopeDispose, shallowRef } from 'vue';

import { useConnectionGroups } from '#app/shared/composables/connection-groups';
import { ACTIVITY_SHOWN, addActivity } from './activity';

// Settings → Agents' data (WP 5.18 plan §3.8): mcp.status and its changes, each connection's access with the
// connections, Projects and policies it is shown with, the snippets, and the activity as `mcp.activity` reports it.
// The core holds all of it and checks it again on every bridge call.

export function useAgents(core: CoreClient) {
  const status = shallowRef<McpStatus | null>(null);
  const snippets = shallowRef<McpSnippet[]>([]);
  const activity = shallowRef<McpActivity[]>([]);
  const error = shallowRef<SuiteError | null>(null);
  const loaded = shallowRef(false);
  const connections = useConnectionGroups<McpAccess>(
    core,
    () => core.mcp.access.list(),
    (cause) => (error.value = cause),
  );

  async function load(): Promise<void> {
    try {
      const [current, shown, calls] = await Promise.all([
        core.mcp.status(),
        // The core answers UNSUPPORTED until it builds snippets (WP 5.18 PR 5): the section says there are none.
        core.mcp.snippets().catch(() => []),
        core.mcp.activity.list({ limit: ACTIVITY_SHOWN }),
        connections.load(),
      ]);
      status.value = current;
      snippets.value = shown;
      activity.value = [...calls]
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, ACTIVITY_SHOWN);
      error.value = null;
    } catch (cause) {
      error.value = toSuiteError(cause);
    } finally {
      loaded.value = true;
    }
  }

  // The bridge's status can change a connection's access; Projects and saved connections are the shared list's.
  const offs = [
    core.on('mcp.changed', (next) => {
      status.value = next;
      connections.reload();
    }),
    core.on('mcp.activity', (call) => {
      activity.value = addActivity(activity.value, call);
    }),
  ];
  onScopeDispose(() => offs.forEach((off) => off()));

  async function setEnabled(enabled: boolean): Promise<void> {
    status.value = await core.mcp.setEnabled({ enabled });
  }

  async function setSource(source: McpSource, enabled: boolean): Promise<void> {
    status.value = await core.mcp.sources.set({ source, enabled });
  }

  /** Read off removes the row, as the core does; INVALID_INPUT (`nameMismatch`, `protectedEnvironment`) is thrown. */
  async function setAccess(params: {
    connectionId: string;
    read: boolean;
    writes: boolean;
    confirmName?: string;
  }): Promise<void> {
    const saved = await core.mcp.access.set(params);
    connections.setAccess(saved.connectionId, saved.read ? saved : null);
  }

  return {
    status,
    snippets,
    activity,
    error,
    loaded,
    groups: connections.groups,
    load,
    setEnabled,
    setSource,
    setAccess,
    rotateToken: () => core.mcp.rotateToken(),
  };
}

export type Agents = ReturnType<typeof useAgents>;
