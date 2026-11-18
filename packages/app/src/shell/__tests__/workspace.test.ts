import {
  WorkspaceStateSchema,
  type ConnectionTabs,
  type EditorSplit,
  type TabState,
  type WorkspaceState,
} from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import { DATABASE_APPLET, DEFAULT_LAYOUT, useWorkspaceStore } from '../stores/workspace';

// Applet ids are permanent; a workspace saved under an id from before that opens the applet it became.

const saved = (activeApplet: string): WorkspaceState => ({
  windowId: 'w1',
  activeApplet,
  database: { activeConnectionId: 'c1', connections: [], layout: structuredClone(DEFAULT_LAYOUT) },
  applets: {},
  activeProject: null,
});

beforeEach(() => setActivePinia(createPinia()));

describe('workspace hydrate', () => {
  it("reads the old 'nebula' id as the database applet", () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(saved('nebula'), true, [DATABASE_APPLET, 'labs']);
    expect(workspace.activeApplet).toBe(DATABASE_APPLET);
    expect(workspace.activeConnectionId).toBe('c1');
    expect(workspace.snapshot().activeApplet).toBe(DATABASE_APPLET);
  });

  it('keeps a known id and falls back to the first applet for an unknown one', () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(saved('labs'), true, [DATABASE_APPLET, 'labs']);
    expect(workspace.activeApplet).toBe('labs');
    workspace.hydrate(saved('constructor'), true, [DATABASE_APPLET, 'labs']);
    expect(workspace.activeApplet).toBe(DATABASE_APPLET);
  });
});

// Database 1.x §6.2 (WP 10.4): with startup.restoreTabs off, only the tabs a tab type always restores come back.
describe('workspace hydrate without restoreTabs', () => {
  const tab = (id: string, connectionId: string, kept: boolean): TabState => ({
    id,
    type: 'fixture.note',
    title: id,
    connectionId,
    pinned: false,
    payload: { kept },
  });
  const withTabs = (): WorkspaceState => ({
    ...saved(DATABASE_APPLET),
    database: {
      activeConnectionId: 'c1',
      connections: [
        {
          connectionId: 'c1',
          tabs: [tab('a', 'c1', false), tab('b', 'c1', true), tab('c', 'c1', true)],
          activeTabId: 'a',
          database: 'app',
          schema: 'public',
        },
        { connectionId: 'c2', tabs: [tab('d', 'c2', false)], activeTabId: 'd', database: null, schema: null },
        { connectionId: 'c3', tabs: [tab('e', 'c3', true)], activeTabId: 'e', database: null, schema: null },
      ],
      layout: structuredClone(DEFAULT_LAYOUT),
    },
  });
  const keep = (t: TabState): boolean => (t.payload as { kept: boolean }).kept;

  it('keeps only the tabs `keep` accepts, drops emptied connections and opens on the welcome view', () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(withTabs(), false, [DATABASE_APPLET], keep);
    expect(workspace.activeConnectionId).toBeNull();
    expect(workspace.activeTab).toBeNull();
    expect(workspace.connections.map((c) => ({ id: c.connectionId, tabs: c.tabs.map((t) => t.id) }))).toEqual(
      [
        { id: 'c1', tabs: ['b', 'c'] },
        { id: 'c3', tabs: ['e'] },
      ],
    );
    expect(workspace.connections[0]).toMatchObject({ database: 'app', schema: 'public' });
  });

  it("shows a kept tab when its connection opens: the saved active one, else the connection's first", () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(withTabs(), false, [DATABASE_APPLET], keep);
    workspace.setActiveConnection('c1');
    expect(workspace.activeTab?.id).toBe('b');
    workspace.setActiveConnection('c3');
    expect(workspace.activeTab?.id).toBe('e');
  });

  it('keeps no tab without `keep`, and ignores it when tabs are restored', () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(withTabs(), false);
    expect(workspace.connections).toEqual([]);
    workspace.hydrate(withTabs(), true, [DATABASE_APPLET], () => false);
    expect(workspace.activeConnectionId).toBe('c1');
    expect(workspace.connections.flatMap((c) => c.tabs.map((t) => t.id))).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});

describe('workspace active Project', () => {
  it('reads a workspace saved without activeProject as No project', () => {
    const workspace = useWorkspaceStore();
    const old: Partial<WorkspaceState> = saved(DATABASE_APPLET);
    delete old.activeProject;
    workspace.hydrate(old as WorkspaceState, true);
    expect(workspace.activeProject).toBeNull();
    expect(workspace.snapshot().activeProject).toBeNull();
  });

  it('saves the active Project, and clears the environment tag with it', () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(
      { ...saved(DATABASE_APPLET), activeProject: { projectId: 'p1', environmentKey: 'local' } },
      true,
    );
    expect(workspace.snapshot().activeProject).toEqual({ projectId: 'p1', environmentKey: 'local' });
    workspace.setActiveProject({ projectId: 'p1', environmentKey: 'production' });
    workspace.environmentTag = 'production';
    expect(workspace.snapshot().activeProject).toEqual({ projectId: 'p1', environmentKey: 'production' });
    workspace.setActiveProject(null);
    expect(workspace.snapshot().activeProject).toBeNull();
    expect(workspace.environmentTag).toBeNull();
  });
});

// WP 5.14 (plan §2.8): the store always holds a layout; a window that never splits saves in the v1 format.
describe('workspace panes', () => {
  const tab = (id: string, kept = false): TabState => ({
    id,
    type: 'fixture.note',
    title: id,
    connectionId: 'c1',
    pinned: false,
    payload: { kept },
  });
  const group = (id: string, tabIds: string[], activeTabId = tabIds[0] ?? null): EditorSplit => ({
    kind: 'group',
    id,
    tabIds,
    activeTabId,
  });
  const twoPanes = (): NonNullable<ConnectionTabs['groups']> => ({
    root: {
      kind: 'split',
      direction: 'row',
      sizes: [0.4, 0.6],
      children: [group('p1', ['a']), group('p2', ['b', 'c'], 'c')],
    },
    activeGroupId: 'p2',
  });
  const withBucket = (bucket: Partial<ConnectionTabs>): WorkspaceState => ({
    ...saved(DATABASE_APPLET),
    database: {
      activeConnectionId: 'c1',
      connections: [
        {
          connectionId: 'c1',
          tabs: [tab('a'), tab('b', true), tab('c')],
          activeTabId: 'b',
          database: 'app',
          schema: null,
          ...bucket,
        },
      ],
      layout: structuredClone(DEFAULT_LAYOUT),
    },
  });

  it('a v1 workspace loads as one pane and saves unchanged', () => {
    const workspace = useWorkspaceStore();
    const v1 = withBucket({});
    workspace.hydrate(v1, true);
    expect(workspace.activeTab?.id).toBe('b');
    expect(workspace.activePane?.tabIds).toEqual(['a', 'b', 'c']);
    expect(workspace.snapshot().database).toEqual(v1.database);
    expect('groups' in (workspace.snapshot().database.connections[0] ?? {})).toBe(false);
  });

  it('a split window saves its layout, its tabs in reading order and the mirrored active tab', () => {
    const workspace = useWorkspaceStore();
    workspace.hydrate(
      withBucket({ tabs: [tab('c'), tab('a'), tab('b', true)], activeTabId: 'a', groups: twoPanes() }),
      true,
    );
    expect(workspace.activeTab?.id).toBe('c');
    expect(workspace.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    const [bucket] = workspace.snapshot().database.connections;
    expect(bucket?.groups).toEqual(twoPanes());
    expect(bucket?.activeTabId).toBe('c');
    expect(bucket?.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(WorkspaceStateSchema.safeParse(workspace.snapshot()).success).toBe(true);
  });

  it('a broken layout loads as one pane holding every tab', () => {
    const workspace = useWorkspaceStore();
    const broken = {
      root: {
        kind: 'split',
        direction: 'row',
        sizes: [0.5, 0.5],
        children: [group('p1', ['a', 'b']), group('p2', ['b', 'c'])],
      },
      activeGroupId: 'p1',
    } as const;
    workspace.hydrate(withBucket({ groups: broken as unknown as ConnectionTabs['groups'] }), true);
    expect(workspace.activePane?.tabIds).toEqual(['a', 'b', 'c']);
    const [bucket] = workspace.snapshot().database.connections;
    expect(bucket?.groups).toBeUndefined();
    expect(WorkspaceStateSchema.safeParse(workspace.snapshot()).success).toBe(true);
  });

  it("without restoreTabs, keeps the kept tabs' panes only, and saves one pane in the v1 format", () => {
    const workspace = useWorkspaceStore();
    const keep = (t: TabState): boolean => (t.payload as { kept: boolean }).kept;
    workspace.hydrate(withBucket({ groups: twoPanes() }), false, [DATABASE_APPLET], keep);
    workspace.setActiveConnection('c1');
    expect(workspace.activeTab?.id).toBe('b');
    const [bucket] = workspace.snapshot().database.connections;
    expect(bucket?.tabs.map((t) => t.id)).toEqual(['b']);
    expect(bucket?.groups).toBeUndefined();
    expect(bucket?.activeTabId).toBe('b');
  });

  it("a new connection's tabs start as one empty pane, and the snapshot passes the contract", () => {
    const workspace = useWorkspaceStore();
    workspace.setActiveConnection('c9');
    expect(workspace.activePane?.tabIds).toEqual([]);
    expect(workspace.activeTab).toBeNull();
    expect(WorkspaceStateSchema.safeParse(workspace.snapshot()).success).toBe(true);
    expect(workspace.snapshot().database.connections[0]).toEqual({
      connectionId: 'c9',
      tabs: [],
      activeTabId: null,
      database: null,
      schema: null,
    });
  });
});
