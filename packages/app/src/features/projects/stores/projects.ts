import type { Project, ProjectEnvironment, ResolvedEnvironment } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { CoreClient } from '#app/shell/types';

// The Projects this app knows and the window's active one (suite integration §4.5, §5.1). The active Project is per
// window and lives in the workspace; this store holds the list and what the active environment resolves to.

export const useProjectsStore = defineStore('projects', () => {
  const workspace = useWorkspaceStore();
  const projects = shallowRef<Project[]>([]);
  /** The active environment with its links resolved; null without an active Project. */
  const resolved = shallowRef<ResolvedEnvironment | null>(null);
  /** Goes up on every `projects.changed` and `servers.changed`, so open views fetch again. */
  const revision = shallowRef(0);

  const byId = (projectId: string): Project | undefined => projects.value.find((p) => p.id === projectId);

  /** The active Project and environment, or null when there is none or it no longer exists. */
  const active = computed<{ project: Project; environment: ProjectEnvironment } | null>(() => {
    const ref = workspace.activeProject;
    const project = ref ? byId(ref.projectId) : undefined;
    const environment = project?.environments.find((e) => e.key === ref?.environmentKey);
    return project && environment && !project.missing ? { project, environment } : null;
  });

  /**
   * The active Project has an environment worth naming and switching: not when its one environment is Local. The
   * sidebar's environment switcher shows only then, and projects.switchEnvironment opens its menu only then.
   */
  const environmentSwitchable = computed(() => {
    const environments = active.value?.project.environments ?? [];
    return environments.length > 1 || (environments.length === 1 && environments[0]?.tag !== 'local');
  });

  async function refresh(core: CoreClient): Promise<void> {
    projects.value = await core.projects.list();
  }

  /** What the shell's environment cue reads: the tag, and "<Project> · <environment>" for its pill. */
  function setCue(result: ResolvedEnvironment | null): void {
    workspace.environmentTag = result?.environment.tag ?? null;
    workspace.scopeLabel = result ? `${result.project.name} · ${result.environment.name}` : null;
  }

  /** Resolves the active environment; a Project changed or gone meanwhile leaves the newer answer in place. */
  async function resolve(core: CoreClient): Promise<void> {
    const ref = workspace.activeProject;
    if (!ref) {
      resolved.value = null;
      setCue(null);
      return;
    }
    const key = JSON.stringify(ref);
    try {
      const result = await core.projects.resolve({
        projectId: ref.projectId,
        environmentKey: ref.environmentKey,
      });
      if (JSON.stringify(workspace.activeProject) !== key) return;
      resolved.value = result;
      setCue(result);
    } catch {
      if (JSON.stringify(workspace.activeProject) !== key) return;
      resolved.value = null;
      setCue(null);
    }
  }

  /** Makes a Project active in this window, on its first environment; null is No project. */
  function select(projectId: string | null): void {
    const environment = projectId === null ? undefined : byId(projectId)?.environments[0];
    if (projectId === null || !environment) {
      workspace.setActiveProject(null);
      resolved.value = null;
      return;
    }
    workspace.setActiveProject({ projectId, environmentKey: environment.key });
  }

  function selectEnvironment(environmentKey: string): void {
    const ref = workspace.activeProject;
    if (!ref || !byId(ref.projectId)?.environments.some((e) => e.key === environmentKey)) return;
    workspace.setActiveProject({ projectId: ref.projectId, environmentKey });
  }

  return {
    projects,
    resolved,
    revision,
    active,
    environmentSwitchable,
    byId,
    refresh,
    resolve,
    select,
    selectEnvironment,
  };
});
