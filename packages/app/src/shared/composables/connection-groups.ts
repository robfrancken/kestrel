import {
  EnvironmentTagSchema,
  toSuiteError,
  type ConnectionConfig,
  type EnvironmentTag,
  type Project,
  type SuiteError,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';

import { useConnectionsStore } from '#app/shell/stores/connections';

// The connections Settings → Agents and Settings → AI list (WP 5.18 plan §3.8 item 3, WP 5.16 plan §3.8 item 3):
// grouped by Project, then No Project, each with whether it is protected and the access the caller holds for it. The
// core decides protection and access again on every call; this only says what to show.

/** A Database connection linked to one of a Project's environments (`projects.resolve`'s links). */
export interface ConnectionLink {
  projectId: string;
  environmentTag: EnvironmentTag;
  /** The environment's effective policy is protected (`safety.effectivePolicy`, its team floor included). */
  protected: boolean;
  connectionId: string;
}

export interface ConnectionRow<A> {
  id: string;
  name: string;
  environment: EnvironmentTag;
  /** Protected as the core decides it (WP 5.18 plan §3.1.4, review of #430). */
  protected: boolean;
  preConnect: boolean;
  /** Null while the connection isn't opted in. */
  access: A | null;
}

export interface ConnectionGroup<A> {
  project: Pick<Project, 'id' | 'name'> | null;
  rows: ConnectionRow<A>[];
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

export function groupConnections<A extends { connectionId: string }>(input: {
  connections: readonly Pick<ConnectionConfig, 'id' | 'name' | 'environment' | 'preConnect'>[];
  projects: readonly Pick<Project, 'id' | 'name'>[];
  links: readonly ConnectionLink[];
  /** The tags whose effective policy is protected (`safety.effectivePolicy({ tag })`). */
  protectedTags: ReadonlySet<EnvironmentTag>;
  access: readonly A[];
}): ConnectionGroup<A>[] {
  const accessById = new Map(input.access.map((a) => [a.connectionId, a]));
  const rank = new Map(input.projects.map((p, index) => [p.id, index]));
  const linksOf = (id: string): ConnectionLink[] =>
    input.links.filter((l) => l.connectionId === id && rank.has(l.projectId));
  const groups = new Map<string | null, ConnectionRow<A>[]>();
  for (const c of input.connections) {
    const links = linksOf(c.id);
    // A connection linked to several Projects is listed once, under the first of them.
    const home = links.map((l) => l.projectId).sort((a, b) => rank.get(a)! - rank.get(b)!)[0] ?? null;
    const row: ConnectionRow<A> = {
      id: c.id,
      name: c.name,
      environment: c.environment,
      protected: isProtected(c.environment, input.protectedTags, links),
      preConnect: c.preConnect != null,
      access: accessById.get(c.id) ?? null,
    };
    groups.set(home, [...(groups.get(home) ?? []), row]);
  }
  const byName = (rows: ConnectionRow<A>[]): ConnectionRow<A>[] =>
    [...rows].sort((a, b) => a.name.localeCompare(b.name));
  return [
    ...input.projects
      .filter((p) => groups.has(p.id))
      .map((p) => ({ project: { id: p.id, name: p.name }, rows: byName(groups.get(p.id)!) })),
    ...(groups.has(null) ? [{ project: null, rows: byName(groups.get(null)!) }] : []),
  ];
}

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

/**
 * The grouped connections with the access `listAccess` reads from the core. Read again whenever a connection is saved
 * or a Project or its links change, since each can protect a connection; the caller calls `reload` on its own access
 * event too. A failed reload goes to `onError`.
 */
export function useConnectionGroups<A extends { connectionId: string }>(
  core: CoreClient,
  listAccess: () => Promise<A[]>,
  onError: (error: SuiteError) => void,
) {
  const connections = shallowRef<ConnectionConfig[]>([]);
  const projects = shallowRef<Project[]>([]);
  const links = shallowRef<ConnectionLink[]>([]);
  const protectedTags = shallowRef<ReadonlySet<EnvironmentTag>>(new Set());
  const access = shallowRef<A[]>([]);
  let generation = 0;

  async function load(): Promise<void> {
    const mine = ++generation;
    const [list, found, granted, tags] = await Promise.all([
      core.connections.list(),
      core.projects.list(),
      listAccess(),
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
  const reload = (): void => {
    load().catch((cause: unknown) => onError(toSuiteError(cause)));
  };

  const offs = [
    core.on('projects.changed', reload),
    // A saved connection can be renamed, retagged or removed: the shell's read model hears of it in this window.
    watch(() => useConnectionsStore().connections, reload),
  ];
  onScopeDispose(() => offs.forEach((off) => off()));

  /** Records what the core saved for one connection: its access, or null once it is off. */
  function setAccess(connectionId: string, saved: A | null): void {
    const others = access.value.filter((a) => a.connectionId !== connectionId);
    access.value = saved === null ? others : [...others, saved];
  }

  return {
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
    reload,
    setAccess,
  };
}
