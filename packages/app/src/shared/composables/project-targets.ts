import type { Project } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { onScopeDispose, shallowRef, watch, type ShallowRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';

// Which saved things of one kind (a link kind, such as the database applet's connections or the shared Servers)
// belong to which Project: the links of every environment of every Project, by name. A Project is a workspace (UI
// design pass principle 9, UI-19), so an applet scopes its list with this. Core data only (projects.list and
// projects.resolve), never the projects feature; nothing with the Projects lab (`labs.projects`) off. Follows
// `projects.changed`, so a link made in another window shows here too.

/** One Project, and the ids of the things of that kind linked to any of its environments. */
export interface ProjectTargets {
  id: string;
  name: string;
  targetIds: readonly string[];
}

async function targetsOf(
  core: CoreClient,
  project: Project,
  applet: string,
  kind: string,
): Promise<ProjectTargets> {
  const resolved = await Promise.all(
    project.environments.map((environment) =>
      core.projects.resolve({ projectId: project.id, environmentKey: environment.key }).catch(() => null),
    ),
  );
  const ids = resolved
    .flatMap((r) => r?.links ?? [])
    .filter((link) => link.applet === applet && link.kind === kind)
    .map((link) => link.targetId);
  return { id: project.id, name: project.name, targetIds: [...new Set(ids)] };
}

/** Every Project, by name, with the things of `applet`'s `kind` linked to it, read once. */
export async function loadProjectTargets(
  core: CoreClient,
  applet: string,
  kind: string,
): Promise<ProjectTargets[]> {
  const all = await core.projects.list();
  const loaded = await Promise.all(all.map((project) => targetsOf(core, project, applet, kind)));
  return loaded.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every Project, by name, with the things of `applet`'s `kind` linked to it. */
export function useProjectTargets(
  core: CoreClient,
  applet: string,
  kind: string,
): Readonly<ShallowRef<ProjectTargets[]>> {
  const settings = useSettingsStore();
  const projects = shallowRef<ProjectTargets[]>([]);
  const revision = shallowRef(0);
  onScopeDispose(core.on('projects.changed', () => revision.value++));

  // Of overlapping loads, the last one asked for wins.
  let latest = 0;
  watch(
    () => [settings.settings['labs.projects'], revision.value] as const,
    async ([enabled]) => {
      const turn = ++latest;
      const next = enabled ? await loadProjectTargets(core, applet, kind).catch(() => []) : [];
      if (turn === latest) projects.value = next;
    },
    { immediate: true },
  );
  return projects;
}

/** The Projects a thing belongs to, by its id. */
export const projectsOf = (projects: readonly ProjectTargets[], targetId: string): string[] =>
  projects.filter((project) => project.targetIds.includes(targetId)).map((project) => project.id);
