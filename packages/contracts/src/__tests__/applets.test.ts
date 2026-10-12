import { describe, expect, it } from 'vitest';

import {
  APPLET_IDS,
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
  it('lists Database, with unique, well-formed ids', () => {
    expect(APPLET_IDS).toContain('database');
    expect(new Set(APPLET_IDS).size).toBe(APPLET_IDS.length);
    for (const id of APPLET_IDS) expect(isAppletId(id)).toBe(true);
  });

  it.each(['database', 'scratchpad', 'dev', 'deploy', 'abc2'])('accepts %s', (id) =>
    expect(isAppletId(id)).toBe(true),
  );
  it.each(['', 'Database', 'my-applet', '2db', 'db.x'])('rejects %j', (id) =>
    expect(isAppletId(id)).toBe(false),
  );
});

describe('catalog names (suite foundation design §5.2)', () => {
  it('every existing method and event has a grandfathered namespace', () => {
    const names = [...Object.keys(CORE_METHODS), ...Object.keys(CORE_EVENTS), ...Object.keys(MAIN_METHODS)];
    expect(catalogNameProblems(names)).toEqual([]);
  });

  it('every grandfathered namespace is shared or Database', () => {
    for (const owner of Object.values(NAMESPACE_OWNERS)) expect(['shared', 'database']).toContain(owner);
  });

  it('accepts a new applet method that starts with its id', () => {
    expect(
      catalogNameProblems(['scratchpad.run', 'scratchpad.session.close'], { scratchpad: 'scratchpad' }),
    ).toEqual([]);
  });

  it('rejects a namespace nobody owns', () => {
    expect(catalogNameProblems(['php.run'])).toEqual([
      '"php.run": namespace "php" has no owner; a new applet\'s names start with its id (spec 02 §5)',
    ]);
  });

  it('rejects a new applet namespace that is not its id', () => {
    expect(catalogNameProblems(['php.run'], { php: 'scratchpad' })).toEqual([
      '"php.run": applet "scratchpad" must name its methods and events "scratchpad.*" (spec 02 §5)',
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
    applets: { scratchpad: { layout, data: { project: 'shop' } } },
  };

  it('round-trips, keeping applet data it does not understand', () => {
    expect(WorkspaceStateSchema.parse(state)).toEqual(state);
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
