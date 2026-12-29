import { realpath } from 'node:fs/promises';
import path from 'node:path';

import type { ConnectionConfig, EnvironmentTag, McpConnection, McpSource, McpTool } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import type { AppStore, McpAccessRecord } from '#core/store/types';
import { isProtectedConnection } from './access';

// WP 5.18 plan §3.1.5: what an agent sees follows its folder. The Project whose folder is the deepest ancestor of the
// folder's real path is the agent's; an agent in a Project sees opted-in connections linked to it, and one in no
// Project only those linked to none. Scope keeps an honest agent in repo A out of repo B's data; it is not a wall,
// since any process of this user can claim any folder. Opt-in is the gate.

export type ProjectRef = { id: string; name: string } | null;

/** `\\host\share` or `//host/share`: never resolved, since realpath would reach the network (review of #421). */
const NETWORK_SHARE = /^[\\/]{2}/;
/** The `/net/<host>` automount, which macOS and Linux's autofs mount on first access (reviews of #427 and #434). */
const AUTOMOUNT = /^\/net(\/|$)/;

const reachesNetwork = (root: string, platform: NodeJS.Platform): boolean =>
  platform === 'win32' ? NETWORK_SHARE.test(root) : AUTOMOUNT.test(root);

const contains = (folder: string, inner: string): boolean => {
  const relative = path.relative(folder, inner);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/** The agent's Project from its folder; null for no folder, one that doesn't resolve, or one in no Project. */
export async function projectForRoot(
  store: AppStore,
  root: string | null,
  platform: NodeJS.Platform = process.platform,
): Promise<ProjectRef> {
  if (root === null || reachesNetwork(root, platform)) return null;
  let real: string;
  try {
    real = await realpath(root);
  } catch {
    return null;
  }
  let found: { id: string; name: string; depth: number } | null = null;
  for (const record of store.projects.list()) {
    const folder = await realpath(record.rootPath).catch(() => record.rootPath);
    if (contains(folder, real) && (found === null || folder.length > found.depth))
      found = { id: record.id, name: record.data.name, depth: folder.length };
  }
  return found && { id: found.id, name: found.name };
}

/** A connection an agent in some scope may see, with what decided it. */
export interface VisibleConnection {
  config: ConnectionConfig;
  access: McpAccessRecord;
  protected: boolean;
  /** Its link to the agent's Project; null for an agent in no Project. */
  environment: { tag: EnvironmentTag; key: string | null; name: string | null };
}

/**
 * The connections an agent in `project` may see: opted in, confirmed again if protected since (plan §3.1.4), and
 * linked to `project`, or, with no Project, linked to none.
 */
export function visibleConnections(
  services: Pick<CoreServices, 'store' | 'connections'>,
  project: ProjectRef,
) {
  const { store } = services;
  const visible: VisibleConnection[] = [];
  for (const access of store.mcp.access()) {
    const config = store.connections.get(access.connectionId);
    if (!config) continue;
    const guarded = isProtectedConnection(services, config.id);
    if (guarded && !access.confirmedProtected) continue;
    const links = store.projectLinks.forTarget('database', 'connection', config.id);
    if (project === null) {
      if (links.length > 0) continue;
      visible.push({
        config,
        access,
        protected: guarded,
        environment: { tag: config.environment, key: null, name: null },
      });
      continue;
    }
    const link = links.find((l) => l.projectId === project.id);
    if (!link) continue;
    const found = store.projects
      .get(project.id)
      ?.data.environments.find((environment) => environment.key === link.environmentKey);
    visible.push({
      config,
      access,
      protected: guarded,
      environment: {
        tag: found?.tag ?? config.environment,
        key: link.environmentKey,
        name: found?.name ?? null,
      },
    });
  }
  return visible;
}

/** Whether agents may write to it: its Writes switch is on, and it isn't protected (plan §3.2.5). */
export const writable = (visible: VisibleConnection): boolean => visible.access.writes && !visible.protected;

/** `bridge.connections`' item: allow-listed fields only, never a host, port, user, database or URL. */
export const toMcpConnection = (visible: VisibleConnection, project: ProjectRef): McpConnection => ({
  id: visible.config.id,
  name: visible.config.name,
  engine: visible.config.engine,
  environment: { ...visible.environment },
  project: project && { id: project.id, name: project.name },
  writes: writable(visible),
});

const ALWAYS: McpTool[] = [
  'list_connections',
  'list_schemas',
  'describe_table',
  'run_query',
  'explain_query',
  // 2.84.0: it saves nothing; the user reviews what it proposes.
  'propose_connection',
];
const SOURCE_TOOLS: Record<McpSource, McpTool[]> = {
  findings: ['list_findings', 'get_finding'],
  requests: ['list_requests', 'get_request'],
  deploys: ['list_deploys'],
};

/** Server observability: the monitor's tools, switched by the setting `mcp.monitor` rather than a source. */
const MONITOR_TOOLS: McpTool[] = [
  'monitor_list_servers',
  'monitor_list_alerts',
  'monitor_list_error_groups',
  'monitor_search_logs',
];
/** The tools behind a switch, in the order they are listed. */
const SWITCHED: McpTool[] = [...Object.values(SOURCE_TOOLS).flat(), ...MONITOR_TOOLS];

/** The source a tool reads; null for a database or monitor tool. */
const sourceOf = (tool: McpTool): McpSource | null =>
  (Object.keys(SOURCE_TOOLS) as McpSource[]).find((source) => SOURCE_TOOLS[source].includes(tool)) ?? null;

/**
 * Whether the user has the tool's switch on now: its source's, or `mcp.monitor` for the monitor's. A database tool has
 * none: each connection's access decides.
 */
export function switchedOn(services: Pick<CoreServices, 'store'>, tool: McpTool): boolean {
  if (MONITOR_TOOLS.includes(tool)) return services.store.settings.get()['mcp.monitor'];
  const source = sourceOf(tool);
  return source === null || services.store.mcp.state().sources[source];
}

/**
 * The tools an agent in `project` has now (plan §3.3): `run_write` with a writable connection, and with a Project, those
 * whose switch is on.
 */
export function toolsFor(
  services: Pick<CoreServices, 'store' | 'connections'>,
  project: ProjectRef,
): McpTool[] {
  const tools = [...ALWAYS];
  if (visibleConnections(services, project).some(writable)) tools.push('run_write');
  if (project !== null) tools.push(...SWITCHED.filter((tool) => switchedOn(services, tool)));
  return tools;
}
