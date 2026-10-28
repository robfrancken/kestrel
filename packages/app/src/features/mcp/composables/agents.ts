import {
  toSuiteError,
  type ConnectionConfig,
  type McpAccess,
  type McpActivity,
  type McpSnippet,
  type McpSource,
  type McpStatus,
  type Project,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, onScopeDispose, shallowRef } from 'vue';

import { ACTIVITY_SHOWN, addActivity } from './activity';
import { groupConnections, type ConnectionLink } from './connections';

// Settings → Agents' data (WP 5.18 plan §3.8): mcp.status and its changes, each connection's access with the
// connections and Projects it is shown with, the snippets, and the activity as `mcp.activity` reports it. The core
// holds all of it and checks it again on every bridge call.

/** Every Database connection linked to a Project environment, from `projects.resolve`. */
async function connectionLinks(core: CoreClient, projects: readonly Project[]): Promise<ConnectionLink[]> {
  const resolved = await Promise.all(
    projects.flatMap((p) =>
      p.environments.map((e) =>
        core.projects.resolve({ projectId: p.id, environmentKey: e.key }).catch(() => null),
      ),
    ),
  );
  return resolved.flatMap((r) =>
    r === null
      ? []
      : r.links
          .filter((l) => l.applet === 'database' && l.kind === 'connection')
          .map((l) => ({
            projectId: r.project.id,
            environmentTag: r.environment.tag,
            connectionId: l.targetId,
          })),
  );
}

export function useAgents(core: CoreClient) {
  const status = shallowRef<McpStatus | null>(null);
  const access = shallowRef<McpAccess[]>([]);
  const snippets = shallowRef<McpSnippet[]>([]);
  const activity = shallowRef<McpActivity[]>([]);
  const connections = shallowRef<ConnectionConfig[]>([]);
  const projects = shallowRef<Project[]>([]);
  const links = shallowRef<ConnectionLink[]>([]);
  const error = shallowRef<SuiteError | null>(null);
  const loaded = shallowRef(false);
  let generation = 0;

  /** Connections, Projects and access: again whenever a Project or its links change, which can protect a connection. */
  async function loadConnections(): Promise<void> {
    const mine = ++generation;
    const [list, found, granted] = await Promise.all([
      core.connections.list(),
      core.projects.list(),
      core.mcp.access.list(),
    ]);
    const linked = await connectionLinks(core, found);
    if (mine !== generation) return;
    connections.value = list.connections;
    projects.value = found;
    links.value = linked;
    access.value = granted;
  }

  async function load(): Promise<void> {
    try {
      const [current, shown, calls] = await Promise.all([
        core.mcp.status(),
        core.mcp.snippets(),
        core.mcp.activity.list({ limit: ACTIVITY_SHOWN }),
        loadConnections(),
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

  const offs = [
    core.on('mcp.changed', (next) => {
      status.value = next;
    }),
    core.on('mcp.activity', (call) => {
      activity.value = addActivity(activity.value, call);
    }),
    core.on('projects.changed', () => {
      loadConnections().catch((cause: unknown) => (error.value = toSuiteError(cause)));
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
    const others = access.value.filter((a) => a.connectionId !== saved.connectionId);
    access.value = saved.read ? [...others, saved] : others;
  }

  return {
    status,
    snippets,
    activity,
    error,
    loaded,
    groups: computed(() =>
      groupConnections({
        connections: connections.value,
        projects: projects.value,
        links: links.value,
        access: access.value,
      }),
    ),
    load,
    setEnabled,
    setSource,
    setAccess,
    rotateToken: () => core.mcp.rotateToken(),
  };
}

export type Agents = ReturnType<typeof useAgents>;
