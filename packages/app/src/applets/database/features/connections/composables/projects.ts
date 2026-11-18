import type { CoreClient } from '@suite/rpc';
import { computed, type ComputedRef } from 'vue';

import { useProjectTargets } from '#app/shared/composables/project-targets';

// Which saved connections belong to which Project, for the start page's list (UI design pass, UI-4a, UI-19): the
// database links of every environment of every Project (shared/composables/project-targets.ts).

/** A Project and the connections linked to any of its environments. */
export interface ProjectSection {
  id: string;
  name: string;
  connectionIds: readonly string[];
}

export function useProjectSections(core: CoreClient): ComputedRef<ProjectSection[]> {
  const projects = useProjectTargets(core, 'database', 'connection');
  return computed(() =>
    projects.value.map((project) => ({
      id: project.id,
      name: project.name,
      connectionIds: project.targetIds,
    })),
  );
}
