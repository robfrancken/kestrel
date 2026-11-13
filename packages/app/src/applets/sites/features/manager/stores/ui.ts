import { PROCESS_KEY_PATTERN, SITE_VIEW_TABS, type SiteViewTab } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef, watch } from 'vue';

import { DEFAULT_LAYOUT, useWorkspaceStore } from '#app/shell/stores/workspace';
import { defaultSiteId } from '../composables/view';
import { useSitesStore } from './sites';

// What the window shows (local sites design §4.4 "Workspace", §11.1): the selected site, its tab and the process its
// Logs tab follows, saved in the window's `applets.sites.data`; the Add site dialog; and a request to open Settings'
// Add a process form (the unknown kind's empty state, §11.2).

/** The contract's list (02 §5.bb), which a sites.openSite link may name; `snapshots` shows for branch sites only. */
export const SITE_TABS = SITE_VIEW_TABS;
export type SiteTab = SiteViewTab;

interface Saved {
  siteId: string | null;
  tab: SiteTab;
  process: string | null;
}

/** The saved choice, keeping only well-formed values: the data comes from disk. */
export function parseSaved(data: unknown): Saved {
  const saved = (typeof data === 'object' && data !== null ? data : {}) as Record<string, unknown>;
  const siteId = saved['siteId'];
  const tab = saved['tab'];
  const process = saved['process'];
  return {
    siteId: typeof siteId === 'string' ? siteId : null,
    tab: (SITE_TABS as readonly unknown[]).includes(tab) ? (tab as SiteTab) : 'overview',
    process: typeof process === 'string' && PROCESS_KEY_PATTERN.test(process) ? process : null,
  };
}

export const useManagerUiStore = defineStore('sites.manager.ui', () => {
  const workspace = useWorkspaceStore();
  const store = useSitesStore();
  /** The site the user picked; null: the default (defaultSiteId). */
  const chosenId = shallowRef<string | null>(null);
  const tab = shallowRef<SiteTab>('overview');
  /** The process the Logs tab shows; null: the site's first. */
  const logProcess = shallowRef<string | null>(null);
  /** The Add site dialog while open, with the folder it starts from (null: the active Project's, if it has no site). */
  const addDialog = shallowRef<{ rootPath: string | null } | null>(null);
  /** The site whose Settings tab should open its Add a process form; Settings clears it once open. */
  const newProcessFor = shallowRef<string | null>(null);

  const shownId = computed(() =>
    store.shown.some((site) => site.id === chosenId.value)
      ? chosenId.value
      : defaultSiteId(store.shown, store.projectId),
  );
  const shown = computed(() => store.byId(shownId.value));

  function select(siteId: string, show: SiteTab = 'overview'): void {
    if (siteId !== chosenId.value) logProcess.value = null;
    chosenId.value = siteId;
    tab.value = show;
  }

  /** Back to the list of sites (under No project; with a Project, its first site). */
  function showList(): void {
    chosenId.value = null;
    tab.value = 'overview';
  }

  /** The site's Logs tab on that process (a branch site's run log, say). */
  function showLog(siteId: string, process: string): void {
    select(siteId, 'logs');
    logProcess.value = process;
  }

  function openAdd(rootPath: string | null = null): void {
    addDialog.value = { rootPath };
  }

  /** The site's Settings tab, with its Add a process form open. */
  function addProcess(siteId: string): void {
    select(siteId, 'settings');
    newProcessFor.value = siteId;
  }

  function save(): void {
    const part = workspace.applets['sites'];
    const data: Saved = { siteId: chosenId.value, tab: tab.value, process: logProcess.value };
    workspace.applets = {
      ...workspace.applets,
      sites: { layout: part?.layout ?? structuredClone(DEFAULT_LAYOUT), data },
    };
  }

  /** Restores the window's choice, then saves it as it changes. Another Project shows its own site first. */
  function listen(): () => void {
    const restored = parseSaved(workspace.applets['sites']?.data);
    chosenId.value = restored.siteId;
    tab.value = restored.tab;
    logProcess.value = restored.process;
    const offs = [
      watch([chosenId, tab, logProcess], save),
      watch(
        () => store.projectId,
        () => {
          chosenId.value = null;
          logProcess.value = null;
        },
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    chosenId,
    tab,
    logProcess,
    addDialog,
    newProcessFor,
    shownId,
    shown,
    select,
    showList,
    showLog,
    openAdd,
    addProcess,
    listen,
  };
});
