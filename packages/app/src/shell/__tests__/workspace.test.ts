import type { WorkspaceState } from '@suite/contracts';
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
