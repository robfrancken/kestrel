import type { Project } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { onScopeDispose, shallowRef, watch, type ShallowRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { ProjectSection } from '../stores/tree';

// Which saved connections belong to which Project, for the start page's list (UI design pass, UI-4a): the database
// links of every environment of every Project, by name. Core data only (projects.list and projects.resolve), never the
// projects feature; nothing with the Projects lab (`labs.projects`) off. Follows `projects.changed`, so a link made in
// another window shows here too.

/** One Project's section: the connections linked to any of its environments. */
async function sectionOf(core: CoreClient, project: Project): Promise<ProjectSection> {
  const resolved = await Promise.all(
    project.environments.map((environment) =>
      core.projects.resolve({ projectId: project.id, environmentKey: environment.key }).catch(() => null),
    ),
  );
  const ids = resolved
    .flatMap((r) => r?.links ?? [])
    .filter((link) => link.applet === 'database' && link.kind === 'connection')
    .map((link) => link.targetId);
  return { id: project.id, name: project.name, connectionIds: [...new Set(ids)] };
}

export function useProjectSections(core: CoreClient): Readonly<ShallowRef<ProjectSection[]>> {
  const settings = useSettingsStore();
  const sections = shallowRef<ProjectSection[]>([]);
  const revision = shallowRef(0);
  onScopeDispose(core.on('projects.changed', () => revision.value++));

  // Of overlapping loads, the last one asked for wins.
  let latest = 0;
  watch(
    () => [settings.settings['labs.projects'], revision.value] as const,
    async ([enabled]) => {
      const turn = ++latest;
      const next = enabled
        ? await core.projects
            .list()
            .then((projects) => Promise.all(projects.map((project) => sectionOf(core, project))))
            .catch(() => [])
        : [];
      if (turn === latest) sections.value = next.sort((a, b) => a.name.localeCompare(b.name));
    },
    { immediate: true },
  );
  return sections;
}
