import {
  EnvironmentTagSchema,
  toSuiteError,
  type ConnectionConfig,
  type EnvironmentTag,
  type McpAccess,
  type McpActivity,
  type McpSnippet,
  type McpSource,
  type McpStatus,
  type Project,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { ACTIVITY_SHOWN, addActivity } from './activity';
import { groupConnections, type ConnectionLink } from './connections';

// Settings → Agents' data (WP 5.18 plan §3.8): mcp.status and its changes, each connection's access with the
// connections, Projects and policies it is shown with, the snippets, and the activity as `mcp.activity` reports it.
// The core holds all of it and checks it again on every bridge call.

/** Every Database connection linked to a Project environment, from `projects.resolve`, with that environment's policy. */
async function connectionLinks(core: CoreClient, projects: readonly Project[]): Promise<ConnectionLink[]> {
  const resolved = await Promise.all(
    projects.flatMap((p) =>
      p.environments.map(async (e) => {
        const at = { projectId: p.id, environmentKey: e.key };
        const [found, policy] = await Promise.all([
          core.projects.resolve(at).catch(() => null),
          core.safety.effectivePolicy(at).catch(() => null),
        ]);
        return found === null ? null : { ...found, protected: policy?.protected === true };
      }),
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
            protected: r.protected,
            connectionId: l.targetId,
          })),
  );
}

/** The tags whose effective policy is protected: the user's own ladder, as the core reads it for a connection. */
async function protectedTagsOf(core: CoreClient): Promise<Set<EnvironmentTag>> {
  const tags = EnvironmentTagSchema.options;
  const policies = await Promise.all(tags.map((tag) => core.safety.effectivePolicy({ tag })));
  return new Set(tags.filter((_tag, index) => policies[index]?.protected === true));
}

export function useAgents(core: CoreClient) {
  const status = shallowRef<McpStatus | null>(null);
  const access = shallowRef<McpAccess[]>([]);
  const snippets = shallowRef<McpSnippet[]>([]);
  const activity = shallowRef<McpActivity[]>([]);
  const connections = shallowRef<ConnectionConfig[]>([]);
  const projects = shallowRef<Project[]>([]);
  const links = shallowRef<ConnectionLink[]>([]);
  const protectedTags = shallowRef<ReadonlySet<EnvironmentTag>>(new Set());
  const error = shallowRef<SuiteError | null>(null);
  const loaded = shallowRef(false);
  let generation = 0;

  /**
   * Connections, Projects, policies and access: again whenever a connection is saved, a Project or its links change, or
   * the bridge's status does, since each can protect a connection or change its access.
   */
  async function loadConnections(): Promise<void> {
    const mine = ++generation;
    const [list, found, granted, tags] = await Promise.all([
      core.connections.list(),
      core.projects.list(),
      core.mcp.access.list(),
      protectedTagsOf(core),
    ]);
    const linked = await connectionLinks(core, found);
    if (mine !== generation) return;
    connections.value = list.connections;
    projects.value = found;
    links.value = linked;
    protectedTags.value = tags;
    access.value = granted;
  }
  const reloadConnections = (): void => {
    loadConnections().catch((cause: unknown) => (error.value = toSuiteError(cause)));
  };

  async function load(): Promise<void> {
    try {
      const [current, shown, calls] = await Promise.all([
        core.mcp.status(),
        // The core answers UNSUPPORTED until it builds snippets (WP 5.18 PR 5): the section says there are none.
        core.mcp.snippets().catch(() => []),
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
      reloadConnections();
    }),
    core.on('mcp.activity', (call) => {
      activity.value = addActivity(activity.value, call);
    }),
    core.on('projects.changed', reloadConnections),
    // A saved connection can be renamed, retagged or removed: the shell's read model hears of it in this window.
    watch(() => useConnectionsStore().connections, reloadConnections),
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
        protectedTags: protectedTags.value,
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
