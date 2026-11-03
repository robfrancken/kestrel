import type { TimelineFilter } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

// What the projects feature's dialogs and menus show. Commands set it; ProjectsOverlay renders it.

/** The overview's Project when there is none to show: it opens on its empty state. */
export const NO_PROJECT = '';

export const useProjectsUiStore = defineStore('projects.ui', () => {
  /** The Project the overview shows; NO_PROJECT: its empty state; null: the overview is closed. */
  const overview = shallowRef<string | null>(null);
  /** The overview opens on its environment editor. */
  const editingEnvironments = shallowRef(false);
  /** The overview's tab, and the Timeline tab's filter (suite principles §6). */
  const tab = shallowRef<'overview' | 'timeline'>('overview');
  const timelineFilter = shallowRef<TimelineFilter>({});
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
    tab.value = 'overview';
  }

  /** shell.openTimeline: the overview of `projectId` on its Timeline tab, filtered. */
  function showTimeline(projectId: string, filter: TimelineFilter): void {
    overview.value = projectId;
    editingEnvironments.value = false;
    timelineFilter.value = { ...filter };
    tab.value = 'timeline';
  }

  return {
    overview,
    editingEnvironments,
    tab,
    timelineFilter,
    showTimeline,
    openFolder,
    projectMenu,
    environmentMenu,
    serverForm,
    showOverview,
  };
});
