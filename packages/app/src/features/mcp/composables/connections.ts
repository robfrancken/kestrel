import type { ConnectionConfig, EnvironmentTag, McpAccess, Project } from '@suite/contracts';

// Settings → Agents' connections (WP 5.18 plan §3.8 item 3): grouped by Project, then No Project, each with its
// access and whether it is protected. The core decides both again on every call; this only says what to show.

/** A Database connection linked to one of a Project's environments (`projects.resolve`'s links). */
export interface ConnectionLink {
  projectId: string;
  environmentTag: EnvironmentTag;
  /** The environment's effective policy is protected (`safety.effectivePolicy`, its team floor included). */
  protected: boolean;
  connectionId: string;
}

export interface ConnectionRow {
  id: string;
  name: string;
  environment: EnvironmentTag;
  /** Protected as the core decides it (plan §3.1.4, review of #430): read is typed, writes refused. */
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

/**
 * The core's rule (coordinator decision on #430): a connection is protected when its tag is staging or production,
 * when its tag's effective policy is protected, or when any environment it is linked to is, by tag or by policy. The
 * tag counts even when the user lowered that environment's rungs.
 */
const isProtected = (
  tag: EnvironmentTag,
  protectedTags: ReadonlySet<EnvironmentTag>,
  links: readonly ConnectionLink[],
): boolean =>
  PROTECTED.has(tag) ||
  protectedTags.has(tag) ||
  links.some((l) => l.protected || PROTECTED.has(l.environmentTag));

export function groupConnections(input: {
  connections: readonly Pick<ConnectionConfig, 'id' | 'name' | 'environment' | 'preConnect'>[];
  projects: readonly Pick<Project, 'id' | 'name'>[];
  links: readonly ConnectionLink[];
  /** The tags whose effective policy is protected (`safety.effectivePolicy({ tag })`). */
  protectedTags: ReadonlySet<EnvironmentTag>;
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
      protected: isProtected(c.environment, input.protectedTags, links),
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
