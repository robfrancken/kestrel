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
/** macOS's `/net/<host>` automount, which mounts on first access (review of #427). */
const AUTOMOUNT = /^\/net(\/|$)/;

const reachesNetwork = (root: string, platform: NodeJS.Platform): boolean =>
  (platform === 'win32' && NETWORK_SHARE.test(root)) || (platform === 'darwin' && AUTOMOUNT.test(root));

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
];
const SOURCE_TOOLS: Record<McpSource, McpTool[]> = {
  findings: ['list_findings', 'get_finding'],
  requests: ['list_requests', 'get_request'],
  deploys: ['list_deploys'],
};

/** The source a tool reads; null for a database tool, which each connection's access decides. */
export const sourceOf = (tool: McpTool): McpSource | null =>
  (Object.keys(SOURCE_TOOLS) as McpSource[]).find((source) => SOURCE_TOOLS[source].includes(tool)) ?? null;

/** The tools an agent in `project` has now (plan §3.3): `run_write` with a writable connection, sources with a Project. */
export function toolsFor(
  services: Pick<CoreServices, 'store' | 'connections'>,
  project: ProjectRef,
): McpTool[] {
  const tools = [...ALWAYS];
  if (visibleConnections(services, project).some(writable)) tools.push('run_write');
  if (project !== null) {
    const { sources } = services.store.mcp.state();
    for (const [source, named] of Object.entries(SOURCE_TOOLS) as [McpSource, McpTool[]][])
      if (sources[source]) tools.push(...named);
  }
  return tools;
}
