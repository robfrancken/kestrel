import type { ConnectionConfig, EnvironmentTag, McpAccess, Project } from '@suite/contracts';

// Settings → Agents' connections (WP 5.18 plan §3.8 item 3): grouped by Project, then No Project, each with its
// access and whether it is protected. The core decides both again on every call; this only says what to show.

/** A Database connection linked to one of a Project's environments (`projects.resolve`'s links). */
export interface ConnectionLink {
  projectId: string;
  environmentTag: EnvironmentTag;
  connectionId: string;
}

export interface ConnectionRow {
  id: string;
  name: string;
  environment: EnvironmentTag;
  /** Staging or production, by its own tag or a linked environment's (plan §3.1.4): read is typed, writes refused. */
  protected: boolean;
  preConnect: boolean;
  /** Null while agents can't read it. */
  access: McpAccess | null;
}

export interface ConnectionGroup {
  project: Pick<Project, 'id' | 'name'> | null;
  rows: ConnectionRow[];
}

/** What the opt-in dialog asks: `typed` for a protected connection, `again` for Confirm again. */
export interface OptInRequest {
  name: string;
  typed: boolean;
  preConnect: boolean;
  again: boolean;
}

const PROTECTED: ReadonlySet<EnvironmentTag> = new Set(['staging', 'production']);

export function groupConnections(input: {
  connections: readonly Pick<ConnectionConfig, 'id' | 'name' | 'environment' | 'preConnect'>[];
  projects: readonly Pick<Project, 'id' | 'name'>[];
  links: readonly ConnectionLink[];
  access: readonly McpAccess[];
}): ConnectionGroup[] {
  const accessById = new Map(input.access.map((a) => [a.connectionId, a]));
  const rank = new Map(input.projects.map((p, index) => [p.id, index]));
  const linksOf = (id: string): ConnectionLink[] =>
    input.links.filter((l) => l.connectionId === id && rank.has(l.projectId));
  const groups = new Map<string | null, ConnectionRow[]>();
  for (const c of input.connections) {
    const links = linksOf(c.id);
    // A connection linked to several Projects is listed once, under the first of them.
    const home = links.map((l) => l.projectId).sort((a, b) => rank.get(a)! - rank.get(b)!)[0] ?? null;
    const row: ConnectionRow = {
      id: c.id,
      name: c.name,
      environment: c.environment,
      protected: PROTECTED.has(c.environment) || links.some((l) => PROTECTED.has(l.environmentTag)),
      preConnect: c.preConnect != null,
      access: accessById.get(c.id) ?? null,
    };
    groups.set(home, [...(groups.get(home) ?? []), row]);
  }
  const byName = (rows: ConnectionRow[]): ConnectionRow[] =>
    [...rows].sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...input.projects
      .filter((p) => groups.has(p.id))
      .map((p) => ({ project: { id: p.id, name: p.name }, rows: byName(groups.get(p.id)!) })),
    ...(groups.has(null) ? [{ project: null, rows: byName(groups.get(null)!) }] : []),
  ];
}
