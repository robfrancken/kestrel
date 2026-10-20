import type { Project } from '@suite/contracts';
import { onScopeDispose, shallowRef, watch, type Ref, type WatchSource } from 'vue';

import { useShell } from '#app/shell/use-shell';

// The Project a view needs (its name, folder and environments): fetched when the id changes and again when the Project
// does, for as long as the calling component lives.

export function useProject(projectId: WatchSource<string | null>): Readonly<Ref<Project | null>> {
  const ctx = useShell();
  const project = shallowRef<Project | null>(null);
  let asked = 0;

  async function load(id: string | null): Promise<void> {
    const mine = (asked += 1);
    const found = id === null ? null : await ctx.core.projects.get({ projectId: id }).catch(() => null);
    if (mine === asked) project.value = found;
  }

  watch(projectId, (id) => void load(id), { immediate: true });
  onScopeDispose(
    ctx.core.on('projects.changed', ({ projectId: changed }) => {
      if (changed === project.value?.id) void load(changed);
    }),
  );
  return project;
}
