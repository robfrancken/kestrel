import {
  suiteError,
  type ActiveProject,
  type AppletWorkspace,
  type ConnectionTabs,
  type EnvironmentTag,
  type PanelLayout,
  type TabState,
  type WorkspaceState,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

// The window's workspace (spec 01 §5.1, 02 §2.10, WP 0.4 items 9–11): the applet on screen and one part per
// applet. The database applet's part holds the active connection, a tab set per connection that comes back when you switch to
// it, and its layout; a later applet's part holds its layout and its own data. Persisted through workspace.save
// (shell/persistence.ts).

export const DATABASE_APPLET = 'database';

/** Applet ids from before the ids were made permanent; a workspace saved with one opens the applet it became. */
const RENAMED_APPLETS: ReadonlyMap<string, string> = new Map([['nebula', DATABASE_APPLET]]);

/** Sizes in px (spec 03 §4). A hidden sidebar keeps its width as a negative number, so toggling restores it. */
export const DEFAULT_LAYOUT: PanelLayout = {
  sidebarWidth: 260,
  rightPanel: { open: false, width: 320, view: null },
  bottomPanel: { open: false, height: 200, view: null },
};

const CLOSED_STACK = 20;

/** A plain copy of reactive workspace data (JSON by contract, spec 02 §1); structuredClone can't copy proxies. */
export const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Each connection's tabs that `keep` accepts; its active tab stays when kept, else its first kept tab is active. */
function keptTabs(saved: ConnectionTabs[], keep: (tab: TabState) => boolean): ConnectionTabs[] {
  return saved.flatMap((bucket) => {
    const tabs = bucket.tabs.filter((tab) => keep(tab));
    if (tabs.length === 0) return [];
    const activeTabId = tabs.some((tab) => tab.id === bucket.activeTabId)
      ? bucket.activeTabId
      : (tabs[0]?.id ?? null);
    return [{ ...bucket, tabs, activeTabId }];
  });
}

export const useWorkspaceStore = defineStore('workspace', () => {
  const windowId = ref('browser');
  const activeApplet = ref(DATABASE_APPLET);
  const activeConnectionId = ref<string | null>(null);
  const connections = ref<ConnectionTabs[]>([]);
  const databaseLayout = ref<PanelLayout>(structuredClone(DEFAULT_LAYOUT));
  /** Later applets' parts, including ones this version doesn't know (kept as loaded). */
  const applets = ref<Record<string, AppletWorkspace>>({});
  /** The window's Project and environment (suite integration §4.5); the projects feature sets it. */
  const activeProject = ref<ActiveProject | null>(null);
  /** The active environment's tag, once the projects feature has resolved it; the window accent reads it. Not saved. */
  const environmentTag = ref<EnvironmentTag | null>(null);
  /** "<Project> · <environment>" for the environment cue's pill, set with `environmentTag`. Not saved. */
  const scopeLabel = ref<string | null>(null);
  /**
   * Home is on screen in front of the active applet (home design §2); the applet's view stays as it was behind it. The
   * shell shows it at start. Not saved.
   */
  const home = ref(false);

  /** The layout of the applet on screen; panels and the shell layout read and write it. */
  const layout = computed<PanelLayout>({
    // setActiveApplet and hydrate make sure the active applet has a part.
    get: () =>
      activeApplet.value === DATABASE_APPLET
        ? databaseLayout.value
        : (applets.value[activeApplet.value]?.layout ?? databaseLayout.value),
    set: (value) => {
      if (activeApplet.value === DATABASE_APPLET) databaseLayout.value = value;
      else
        applets.value = {
          ...applets.value,
          [activeApplet.value]: { data: applets.value[activeApplet.value]?.data ?? null, layout: value },
        };
    },
  });
  /** Recently closed tabs per connection, newest last. Not persisted. */
  const closed = ref<Record<string, TabState[]>>({});

  const bucket = (connectionId: string): ConnectionTabs => {
    let found = connections.value.find((c) => c.connectionId === connectionId);
    if (!found) {
      found = { connectionId, tabs: [], activeTabId: null, database: null, schema: null };
      connections.value.push(found);
      // Return the reactive copy the array now holds, not the plain object.
      return connections.value.find((c) => c.connectionId === connectionId) ?? found;
    }
    return found;
  };

  // Tabs are the database applet's: a later applet keeps its own in `data` (its spec decides how).
  const activeBucket = computed(() =>
    activeApplet.value !== DATABASE_APPLET || activeConnectionId.value === null
      ? null
      : (connections.value.find((c) => c.connectionId === activeConnectionId.value) ?? null),
  );
  const tabs = computed<readonly TabState[]>(() => activeBucket.value?.tabs ?? []);
  const activeTab = computed(() => tabs.value.find((t) => t.id === activeBucket.value?.activeTabId) ?? null);

  function setActiveConnection(connectionId: string | null): void {
    activeConnectionId.value = connectionId;
    if (connectionId !== null) bucket(connectionId);
  }

  /** Shows another applet; its part of the workspace is kept as it was. */
  function setActiveApplet(appletId: string): void {
    if (appletId !== DATABASE_APPLET && !applets.value[appletId])
      applets.value = {
        ...applets.value,
        [appletId]: { layout: structuredClone(DEFAULT_LAYOUT), data: null },
      };
    activeApplet.value = appletId;
  }

  /** The tabs of a connection, creating its tab set; throws when no connection is active. */
  function current(): ConnectionTabs {
    if (activeApplet.value !== DATABASE_APPLET)
      throw suiteError('UNSUPPORTED', `The ${activeApplet.value} applet has no shell tabs`, {
        hint: 'Shell tabs belong to Database connections.',
      });
    if (activeConnectionId.value === null)
      throw suiteError('INVALID_INPUT', 'Open a connection before opening tabs', {
        hint: 'Tabs belong to a connection.',
      });
    return bucket(activeConnectionId.value);
  }

  function pushClosed(connectionId: string, tab: TabState): void {
    const stack = [...(closed.value[connectionId] ?? []), plain(tab)].slice(-CLOSED_STACK);
    closed.value = { ...closed.value, [connectionId]: stack };
  }

  function popClosed(connectionId: string): TabState | null {
    const stack = [...(closed.value[connectionId] ?? [])];
    const tab = stack.pop() ?? null;
    closed.value = { ...closed.value, [connectionId]: stack };
    return tab;
  }

  function setActiveProject(project: ActiveProject | null): void {
    activeProject.value = project ? { ...project } : null;
    if (project === null) {
      environmentTag.value = null;
      scopeLabel.value = null;
    }
  }

  /**
   * Replaces state with a loaded workspace. Without `restoreTabs`, keeps the layouts and applet data, and only the tabs
   * `keep` accepts (unsaved file text, database 1.x §6.1): no connection is active, so the window opens on the welcome
   * view. `known` lists the registered applets: an unknown saved `activeApplet` falls back to the first of them.
   */
  function hydrate(
    state: WorkspaceState,
    restoreTabs: boolean,
    known: readonly string[] = [DATABASE_APPLET],
    keep: (tab: TabState) => boolean = () => false,
  ): void {
    windowId.value = state.windowId;
    databaseLayout.value = { ...structuredClone(DEFAULT_LAYOUT), ...structuredClone(state.database.layout) };
    connections.value = restoreTabs
      ? structuredClone(state.database.connections)
      : keptTabs(structuredClone(state.database.connections), keep);
    activeConnectionId.value = restoreTabs ? state.database.activeConnectionId : null;
    applets.value = structuredClone(state.applets);
    activeProject.value = state.activeProject ? { ...state.activeProject } : null;
    const saved = RENAMED_APPLETS.get(state.activeApplet) ?? state.activeApplet;
    setActiveApplet(known.includes(saved) ? saved : (known[0] ?? DATABASE_APPLET));
  }

  function snapshot(): WorkspaceState {
    return {
      windowId: windowId.value,
      activeApplet: activeApplet.value,
      database: {
        activeConnectionId: activeConnectionId.value,
        connections: plain(connections.value),
        layout: plain(databaseLayout.value),
      },
      applets: plain(applets.value),
      activeProject: activeProject.value ? { ...activeProject.value } : null,
    };
  }

  return {
    windowId,
    activeApplet,
    activeConnectionId,
    connections,
    applets,
    activeProject,
    environmentTag,
    scopeLabel,
    home,
    layout,
    closed,
    activeBucket,
    tabs,
    activeTab,
    setActiveConnection,
    setActiveApplet,
    setActiveProject,
    current,
    pushClosed,
    popClosed,
    hydrate,
    snapshot,
  };
});
