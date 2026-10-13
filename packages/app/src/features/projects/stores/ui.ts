import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// What the projects feature's dialogs and menus show. Commands set it; ProjectsOverlay renders it.

export const useProjectsUiStore = defineStore('projects.ui', () => {
  /** The Project the overview shows; null: the overview is closed. */
  const overview = shallowRef<string | null>(null);
  /** The overview opens on its environment editor. */
  const editingEnvironments = shallowRef(false);
  /** The folder picked for "Open folder as Project…", while its dialog is open. */
  const openFolder = shallowRef<string | null>(null);
  /** The Project picker's and the environment picker's menus. */
  const projectMenu = shallowRef(false);
  const environmentMenu = shallowRef(false);
  /** The Server form: null closed, 'new' to create, else a Server id. Linking: the environment a new Server joins. */
  const serverForm = shallowRef<{
    serverId: string | null;
    linkTo: { projectId: string; environmentKey: string } | null;
  } | null>(null);

  function showOverview(projectId: string, environments = false): void {
    overview.value = projectId;
    editingEnvironments.value = environments;
  }

  return {
    overview,
    editingEnvironments,
    openFolder,
    projectMenu,
    environmentMenu,
    serverForm,
    showOverview,
  };
});
