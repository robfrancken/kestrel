import { computed, type ComputedRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';

// A Project is a workspace (UI design pass principle 9, UI-19): with one open in the window, an applet lists only
// that Project's things; with No project, only what belongs to no Project; with the Projects lab off there are no
// Projects to scope by, so everything shows. Every applet reads its scope here, from shell state only.

export type ProjectScope = { kind: 'all' } | { kind: 'project'; projectId: string } | { kind: 'none' };

/** The window's scope: its Project, No project, or everything while the Projects lab is off. */
export function useProjectScope(): ComputedRef<ProjectScope> {
  const settings = useSettingsStore();
  const workspace = useWorkspaceStore();
  return computed(() => {
    if (!settings.settings['labs.projects']) return { kind: 'all' };
    const active = workspace.activeProject;
    return active ? { kind: 'project', projectId: active.projectId } : { kind: 'none' };
  });
}

/** The window's Project id, or null for No project and while the Projects lab is off. */
export const scopedProjectId = (scope: ProjectScope): string | null =>
  scope.kind === 'project' ? scope.projectId : null;

/**
 * Whether an item shows in the scope, given the Projects it belongs to: an item in several Projects shows in each, and
 * one in none shows only under No project.
 */
export function inProjectScope(scope: ProjectScope, projectIds: readonly (string | null)[]): boolean {
  const ids = projectIds.filter((id): id is string => id !== null);
  if (scope.kind === 'all') return true;
  if (scope.kind === 'none') return ids.length === 0;
  return ids.includes(scope.projectId);
}
