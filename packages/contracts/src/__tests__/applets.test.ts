import { describe, expect, it } from 'vitest';

import {
  APPLET_IDS,
  APPLET_NAMESPACES,
  catalogNameProblems,
  CORE_EVENTS,
  CORE_METHODS,
  isAppletId,
  MAIN_METHODS,
  NAMESPACE_OWNERS,
  WorkspaceStateSchema,
  type WorkspaceState,
} from '../index';

describe('applet ids', () => {
  it('lists the database, code, sites, review, deploy and monitor applets in rail order, with unique, well-formed ids', () => {
    expect(APPLET_IDS).toEqual(['database', 'code', 'sites', 'review', 'deploy', 'monitor']);
    expect(new Set(APPLET_IDS).size).toBe(APPLET_IDS.length);
    for (const id of APPLET_IDS) expect(isAppletId(id)).toBe(true);
  });

  it.each(['database', 'code', 'sites', 'deploy', 'review', 'monitor', 'abc2'])('accepts %s', (id) =>
    expect(isAppletId(id)).toBe(true),
  );
  it.each(['', 'Database', 'my-applet', '2db', 'db.x'])('rejects %j', (id) =>
    expect(isAppletId(id)).toBe(false),
  );
});

describe('catalog names (suite foundation design §5.2)', () => {
  it("every method and event has a grandfathered namespace or its applet's own", () => {
    const names = [...Object.keys(CORE_METHODS), ...Object.keys(CORE_EVENTS), ...Object.keys(MAIN_METHODS)];
    expect(catalogNameProblems(names, APPLET_NAMESPACES)).toEqual([]);
  });

  it('gives each applet namespace to an applet of this version', () => {
    for (const applet of Object.values(APPLET_NAMESPACES)) expect(APPLET_IDS).toContain(applet);
  });

  it('every grandfathered namespace belongs to shared or to the database applet', () => {
    for (const owner of Object.values(NAMESPACE_OWNERS)) expect(['shared', 'database']).toContain(owner);
  });

  it('sync is a shared namespace (WP 5.20)', () => {
    expect(NAMESPACE_OWNERS.sync).toBe('shared');
  });

  it('plugins is a shared namespace (WP 5.2)', () => {
    expect(NAMESPACE_OWNERS.plugins).toBe('shared');
  });

  it('owns projects and servers as shared namespaces (suite integration design §4)', () => {
    expect(NAMESPACE_OWNERS.projects).toBe('shared');
    expect(NAMESPACE_OWNERS.servers).toBe('shared');
  });

  it('owns accounts as a shared namespace (review design §3.6, RV2)', () => {
    expect(NAMESPACE_OWNERS.accounts).toBe('shared');
  });

  it('owns themes as a shared namespace (theming design §5)', () => {
    expect(NAMESPACE_OWNERS.themes).toBe('shared');
  });

  it('owns egress, timeline and notifications as shared namespaces, and keeps safety (suite principles §3–§7)', () => {
    for (const namespace of ['egress', 'timeline', 'notifications', 'notification'])
      expect(NAMESPACE_OWNERS[namespace], namespace).toBe('shared');
    expect(NAMESPACE_OWNERS.safety).toBe('database');
  });

  it('owns sqlFiles as a database namespace (database 1.x §6.2)', () => {
    expect(NAMESPACE_OWNERS.sqlFiles).toBe('database');
  });

  it('owns explain, activity, users and diff as database namespaces (WP 4.1)', () => {
    for (const namespace of ['explain', 'activity', 'users', 'diff'])
      expect(NAMESPACE_OWNERS[namespace], namespace).toBe('database');
  });

  it('owns snippets as a database namespace (WP 5.13)', () => {
    expect(NAMESPACE_OWNERS.snippets).toBe('database');
  });

  it('owns diagram as a database namespace (WP 5.8)', () => {
    expect(NAMESPACE_OWNERS.diagram).toBe('database');
  });

  it('owns chart as a database namespace (WP 5.15)', () => {
    expect(NAMESPACE_OWNERS.chart).toBe('database');
  });

  it('accepts a new applet method that starts with its id', () => {
    expect(catalogNameProblems(['code.run', 'code.session.close'], { code: 'code' })).toEqual([]);
  });

  it('rejects a namespace nobody owns', () => {
    expect(catalogNameProblems(['php.run'])).toEqual([
      '"php.run": namespace "php" has no owner; a new applet\'s names start with its id (spec 02 §5)',
    ]);
  });

  it('rejects a new applet namespace that is not its id', () => {
    expect(catalogNameProblems(['php.run'], { php: 'code' })).toEqual([
      '"php.run": applet "code" must name its methods and events "code.*" (spec 02 §5)',
    ]);
  });

  it('rejects a name without a namespace', () => {
    expect(catalogNameProblems(['run'])).toEqual(['"run": names are "<namespace>.<name>" (spec 02 §5)']);
  });
});

describe('WorkspaceState (spec 02 §2.10)', () => {
  const layout = {
    sidebarWidth: 260,
    rightPanel: { open: false, width: 320, view: null },
    bottomPanel: { open: true, height: 200, view: 'consoleLog' },
  };
  const state: WorkspaceState = {
    windowId: 'w1',
    activeApplet: 'database',
    database: { activeConnectionId: null, connections: [], layout },
    applets: { code: { layout, data: { project: 'shop' } } },
    activeProject: null,
  };

  it('round-trips, keeping applet data it does not understand', () => {
    expect(WorkspaceStateSchema.parse(state)).toEqual(state);
  });

  it('parses a window saved before Projects, with no active Project', () => {
    const saved: Partial<typeof state> = { ...state };
    delete saved.activeProject;
    expect(WorkspaceStateSchema.parse(saved)).toEqual({ ...saved, activeProject: null });
  });

  it('keeps the active Project and environment', () => {
    const active = { ...state, activeProject: { projectId: 'p1', environmentKey: 'staging' } };
    expect(WorkspaceStateSchema.parse(active)).toEqual(active);
  });

  it('keeps parts for applet ids this version does not know', () => {
    const future = { ...state, activeApplet: 'deploy', applets: { deploy: { layout, data: [1, 2] } } };
    expect(WorkspaceStateSchema.parse(future)).toEqual(future);
  });

  it('rejects a malformed applet id', () => {
    expect(WorkspaceStateSchema.safeParse({ ...state, activeApplet: 'Data Base' }).success).toBe(false);
    expect(
      WorkspaceStateSchema.safeParse({ ...state, applets: { 'my applet': { layout, data: null } } }).success,
    ).toBe(false);
  });

  it('rejects the pre-suite shape', () => {
    expect(
      WorkspaceStateSchema.safeParse({ windowId: 'w1', activeConnectionId: null, connections: [], layout })
        .success,
    ).toBe(false);
  });
});
