import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { WorkspaceState } from '@suite/contracts';
import { createCoreClient, createMemoryPair, type CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryStore, silentLogger, startCore, type AppStore, type CoreHandle } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import { connectionConfig, grantProjectFolder } from '../runtime/fakes';

// projects.* wiring through startCore and a real RPC client: handlers, start-up sweep, connection clean-up and the
// workspace hooks.

const paths = { dataDir: '/nowhere/data', tempDir: '/nowhere/tmp', logsDir: '/nowhere/logs' };
const handles: CoreHandle[] = [];
const dirs: string[] = [];
const stores: AppStore[] = [];
afterEach(() => {
  stores.length = 0;
  for (const handle of handles.splice(0)) handle.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function start(store: AppStore = createMemoryStore()): { core: CoreHandle; client: CoreClient } {
  const core = startCore({ parentPort: null, paths, store, logger: silentLogger, validateResults: true });
  handles.push(core);
  stores.push(store);
  const [client, server] = createMemoryPair();
  core.connect(server);
  return { core, client: createCoreClient(client, { windowId: 'w1', validateResults: true }) };
}

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-project-handlers-'));
  dirs.push(dir);
  // The user chose it in the Locate… dialog (ROB-121).
  for (const store of stores) grantProjectFolder(store, dir);
  return dir;
}

const layout = {
  sidebarWidth: 240,
  rightPanel: { open: false, width: 300, view: null },
  bottomPanel: { open: false, height: 200, view: null },
};

const windowState = (activeProject: WorkspaceState['activeProject']): WorkspaceState => ({
  windowId: 'w1',
  activeApplet: 'database',
  database: { activeConnectionId: null, connections: [], layout },
  applets: {},
  activeProject,
});

describe('projects.* through the core', () => {
  it('creates, links, resolves and removes', async () => {
    const store = createMemoryStore();
    const { client } = start(store);
    store.connections.save(connectionConfig({ id: 'c1', name: 'shop-db' }));
    const project = await client.projects.create({ rootPath: folder() });
    const ref = {
      projectId: project.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'c1',
    };
    await client.projects.link(ref);
    const resolved = await client.projects.resolve({ projectId: project.id, environmentKey: 'local' });
    expect(resolved.links.map((link) => link.name)).toEqual(['shop-db']);
    await client.projects.remove({ projectId: project.id });
    await expect(client.projects.get({ projectId: project.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('drops links when their connection is deleted', async () => {
    const store = createMemoryStore();
    const { client } = start(store);
    store.connections.save(connectionConfig({ id: 'c1' }));
    const project = await client.projects.create({ rootPath: folder() });
    await client.projects.link({
      projectId: project.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'c1',
    });
    const seen = new Promise((resolve) => client.on('projects.changed', resolve));
    await client.connections.delete({ id: 'c1' });
    await expect(seen).resolves.toEqual({ projectId: project.id, reason: 'links' });
    expect(store.projectLinks.forProject(project.id)).toEqual([]);
  });

  it('sweeps dangling links at start-up', () => {
    const store = createMemoryStore();
    const record = store.projects.insert({
      rootPath: folder(),
      data: {
        name: 'p',
        color: null,
        environments: [],
        detected: {
          laravel: false,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    store.projectLinks.add({
      projectId: record.id,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: 'gone',
    });
    start(store);
    expect(store.projectLinks.forProject(record.id)).toEqual([]);
  });

  it('watches the Projects active in saved windows, and loads old windows with no active Project', async () => {
    const store = createMemoryStore();
    const { core, client } = start(store);
    const project = await client.projects.create({ rootPath: folder() });
    await client.workspace.save({ state: windowState({ projectId: project.id, environmentKey: 'local' }) });
    expect(runtimeInternals(core.services).projects.watching()).toEqual([project.id]);
    await client.workspace.deleteWindow({ windowId: 'w1' });
    expect(runtimeInternals(core.services).projects.watching()).toEqual([]);

    const old: Partial<WorkspaceState> = windowState(null);
    delete old.activeProject;
    store.workspace.save(old as WorkspaceState);
    expect(await client.workspace.load({ windowId: 'w1' })).toEqual(windowState(null));
  });
});
