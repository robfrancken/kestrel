import { toast } from 'vue-sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { memoryStorage } from '#app/shell/__tests__/harness';
import { useProjectsStore } from '../stores/projects';
import { mountProjects, PROJECT_IDS, settle, until, watchMethods, type TestApp } from './helpers';

// I4 task 1, Review Focus 1: the projects store, the window's active Project, and the flag.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

/** Mounts once with the active Project set, lets the workspace save, and unmounts; returns the storage. */
async function savedOn(projectId: string, environmentKey: string) {
  const storage = memoryStorage();
  const first = await mountProjects({ storage });
  await until(() => useProjectsStore().projects.length > 0);
  first.shell.workspace.setActiveProject({ projectId, environmentKey });
  await settle(600);
  first.unmount();
  return { storage, mock: first.mock };
}

describe('projects store', () => {
  it('lists the Projects and resolves the active environment', async () => {
    app = await mountProjects();
    const store = useProjectsStore();
    await until(() => store.projects.length === 3);
    store.select(PROJECT_IDS.shop);
    expect(app.shell.workspace.activeProject).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
    });
    store.selectEnvironment('production');
    await until(() => store.resolved?.environment.key === 'production');
    expect(store.active?.environment.name).toBe('Production');
    expect(app.shell.workspace.environmentTag).toBe('production');
    // The environment cue's pill (design language D3).
    expect(app.shell.workspace.scopeLabel).toBe('shop · Production');
    expect(store.resolved?.links.map((l) => l.kind).sort()).toEqual(['connection', 'server']);
    store.select(null);
    expect(app.shell.workspace.activeProject).toBeNull();
    expect(app.shell.workspace.environmentTag).toBeNull();
    expect(app.shell.workspace.scopeLabel).toBeNull();
  });

  it('ignores an environment the active Project does not have', async () => {
    app = await mountProjects();
    const store = useProjectsStore();
    await until(() => store.projects.length === 3);
    store.select(PROJECT_IDS.shop);
    store.selectEnvironment('nope');
    expect(app.shell.workspace.activeProject?.environmentKey).toBe('local');
  });

  it('refreshes on projects.changed from another window', async () => {
    app = await mountProjects();
    const store = useProjectsStore();
    await until(() => store.projects.length === 3);
    const other = app.mock.createClient({ windowId: 'w-other' });
    await other.projects.update({ projectId: PROJECT_IDS.shop, patch: { name: 'shop-renamed' } });
    await until(() => store.byId(PROJECT_IDS.shop)?.name === 'shop-renamed');
  });

  it('falls back to No project with a toast when the restored Project was removed', async () => {
    const { storage } = await savedOn(PROJECT_IDS.shop, 'staging');
    // Another window removes it while this one is closed.
    const warn = vi.spyOn(toast, 'warning');
    const keep = memoryStorage();
    for (const [k, v] of storage.data) keep.setItem(k, v);
    app = await mountProjects({ storage: keep });
    await app.mock.createClient().projects.remove({ projectId: PROJECT_IDS.shop });
    await until(() => app?.shell.workspace.activeProject === null);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('restores No project, once, for a Project whose environment is gone', async () => {
    const { storage } = await savedOn(PROJECT_IDS.shop, 'staging');
    const saved = [...storage.data.entries()];
    // Edit the saved workspace: an environment key the Project doesn't have.
    for (const [k, v] of saved)
      if (v.includes('"activeProject"')) storage.setItem(k, v.replaceAll('"staging"', '"qa"'));
    const warn = vi.spyOn(toast, 'warning');
    app = await mountProjects({ storage });
    await until(() => useProjectsStore().projects.length === 3);
    await settle(50);
    expect(app.shell.workspace.activeProject).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('restores No project for a Project whose folder is missing', async () => {
    const { storage } = await savedOn(PROJECT_IDS.oldShop, 'local');
    app = await mountProjects({ storage });
    await until(() => useProjectsStore().projects.length === 3);
    await settle(50);
    expect(app.shell.workspace.activeProject).toBeNull();
  });

  it('with the flag off, calls nothing in projects.* and keeps the saved Project as it was', async () => {
    const { storage } = await savedOn(PROJECT_IDS.shop, 'staging');
    app = await mountProjects({ storage, settings: { 'labs.projects': false } });
    const methods = watchMethods(app);
    await app.mock.createClient().projects.update({ projectId: PROJECT_IDS.shop, patch: { name: 'x' } });
    await settle(50);
    expect(useProjectsStore().projects).toEqual([]);
    expect(methods.filter((m) => m.startsWith('projects.') || m.startsWith('servers.'))).toEqual([]);
    expect(app.shell.workspace.activeProject).toEqual({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    expect(app.shell.workspace.environmentTag).toBeNull();
  });
});
