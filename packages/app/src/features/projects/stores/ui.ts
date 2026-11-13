import type { TimelineFilter } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// What the projects feature's dialogs, menus and page show. Commands set it; ProjectsOverlay and the Projects page
// (composables/page.ts, whose params name the Project) render it.

export const useProjectsUiStore = defineStore('projects.ui', () => {
  /** The Project page opens on its environment editor. */
  const editingEnvironments = shallowRef(false);
  /** The Project page's view, and the timeline's filter (suite principles §6). */
  const tab = shallowRef<'overview' | 'timeline'>('overview');
  const timelineFilter = shallowRef<TimelineFilter>({});
  /** The folder picked for "Open folder as Project…", while its dialog is open. */
  const openFolder = shallowRef<string | null>(null);
  /** The sidebar's Project switcher menu: the Projects. */
  const switcherMenu = shallowRef(false);
  /** The sidebar's environment switcher menu: the active Project's environments (the title bar's chip opens it too). */
  const environmentMenu = shallowRef(false);
  /** The Server form: null closed, 'new' to create, else a Server id. Linking: the environment a new Server joins. */
  const serverForm = shallowRef<{
    serverId: string | null;
    linkTo: { projectId: string; environmentKey: string } | null;
  } | null>(null);

  return { editingEnvironments, tab, timelineFilter, openFolder, switcherMenu, environmentMenu, serverForm };
});
