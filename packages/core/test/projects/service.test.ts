import {
  existsSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ProjectLinkRef, ServerDraft, WorkspaceState } from '@suite/contracts';
import * as fs from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearTouched, touchedPaths } from '../files/fs-guard';
import { projectFilePath } from '#core/projects/file';
import { createProjectsService, type ProjectsService } from '#core/projects/service';
import { silentLogger } from '#core/server/logger';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore } from '#core/store/types';
import { connectionConfig, grantProjectFolder, recordingEvents, savedGrants } from '../runtime/fakes';

vi.mock('node:fs/promises', async (original) =>
  (await import('../files/fs-guard')).guardedFs(await original()),
);

// projects.* behaviour (suite integration design §3–§4.1) on real temp folders, a memory store and recorded events.

const settle = (ms = 500) => new Promise((resolve) => setTimeout(resolve, ms));

const server: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
};

const LOCAL = { key: 'local', name: 'Local', tag: 'local' as const };
const PRODUCTION = { key: 'production', name: 'Production', tag: 'production' as const };

let dirs: string[];
let store: AppStore;
let events: ReturnType<typeof recordingEvents>;
let service: ProjectsService;

/** A temp folder; the user chose it for a Project (`granted`, the default) or not (ROB-121). */
function folder(name = 'shop', granted = true): string {
  const base = mkdtempSync(path.join(tmpdir(), 'suite-projects-'));
  dirs.push(base);
  const dir = path.join(base, name);
  mkdirSync(dir);
  if (granted) grantProjectFolder(store, dir);
  return dir;
}

/** A folder the user chose for a Project and that is gone since. */
function goneFolder(): string {
  const dir = folder('gone');
  rmSync(dir, { recursive: true });
  return dir;
}

const putFile = (root: string, text: string) => {
  mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
  writeFileSync(projectFilePath(root), text);
};

const changes = () => events.of('projects.changed').map((e) => e.payload);

/** Makes a Project active in a window; fs.watch on macOS misses changes made in its first moments. */
async function activate(windowId: string, projectId: string | null): Promise<void> {
  const state = {
    windowId,
    activeApplet: 'database',
    database: {
      activeConnectionId: null,
      connections: [],
      layout: {
        sidebarWidth: 240,
        rightPanel: { open: false, width: 300, view: null },
        bottomPanel: { open: false, height: 200, view: null },
      },
    },
    applets: {},
    activeProject: projectId === null ? null : { projectId, environmentKey: 'local' },
  } satisfies WorkspaceState;
  store.workspace.save(state);
  service.syncWatches();
  await settle(150);
}

beforeEach(() => {
  dirs = [];
  store = createMemoryStore();
  events = recordingEvents();
  service = createProjectsService({
    store,
    events,
    logger: silentLogger,
    grants: savedGrants(store),
    watchDebounceMs: 100,
  });
});
afterEach(() => {
  service.close();
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe('projects.create and projects.detect', () => {
  const notChosen = { code: 'INVALID_INPUT', data: { reason: 'notChosen' } };

  it('projects.detect refuses an ungranted folder without reading it', async () => {
    const root = folder('shop', false);
    writeFileSync(path.join(root, 'composer.json'), '{}');
    clearTouched();
    await expect(service.detect(root)).rejects.toMatchObject(notChosen);
    expect(touchedPaths(fs)).toEqual([]);
    grantProjectFolder(store, root);
    expect((await service.detect(root)).laravel).toBe(false);
  });

  it("projects.detect says whether the folder's project file is absent, valid or invalid, writing nothing", async () => {
    const root = folder();
    expect((await service.detect(root)).fileState).toBe('absent');
    putFile(root, JSON.stringify({ version: 1, environments: [LOCAL] }));
    expect((await service.detect(root)).fileState).toBe('ok');
    putFile(root, '{ broken');
    expect((await service.detect(root)).fileState).toBe('invalid');
    expect(readFileSync(projectFilePath(root), 'utf8')).toBe('{ broken');
    expect(store.projects.list()).toEqual([]);
  });

  it('projects.create and update(rootPath) need a project grant', async () => {
    const loose = folder('loose', false);
    await expect(service.create({ rootPath: loose })).rejects.toMatchObject(notChosen);
    expect(store.projects.list()).toEqual([]);
    const project = await service.create({ rootPath: folder() });
    await expect(service.update(project.id, { rootPath: loose })).rejects.toMatchObject(notChosen);
    expect((await service.get(project.id)).rootPath).toBe(project.rootPath);
    // A grant for another kind is not a Project's.
    store.savedPathGrants.remove('project', realpathSync(loose));
    store.savedPathGrants.put({
      kind: 'database',
      path: realpathSync(loose),
      chosen: loose,
      folderId: null,
      chosenAt: new Date().toISOString(),
    });
    await expect(service.create({ rootPath: loose })).rejects.toMatchObject(notChosen);
    grantProjectFolder(store, loose);
    expect((await service.update(project.id, { rootPath: loose })).rootPath).toBe(loose);
  });

  it('a stored Project root keeps working (no grant needed after create)', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    store.savedPathGrants.remove('project', realpathSync(root));
    expect((await service.get(project.id)).missing).toBe(false);
    expect((await service.update(project.id, { name: 'Renamed' })).name).toBe('Renamed');
    expect((await service.resolve(project.id, 'local')).environment.key).toBe('local');
  });

  it('creates a Project named after its folder, with one local environment', async () => {
    const root = folder('shop');
    const project = await service.create({ rootPath: root });
    expect(project).toEqual({
      id: expect.any(String) as string,
      name: 'shop',
      rootPath: root,
      color: null,
      environments: [LOCAL],
      detected: {
        laravel: false,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
        php: false,
      },
      missing: false,
      fileState: 'absent',
      fileError: null,
      fileName: null,
    });
    expect(changes()).toEqual([{ projectId: project.id, reason: 'record' }]);
    expect(await service.list()).toEqual([project]);
  });

  it('takes the name and environments from an existing project file, and detects facts', async () => {
    const root = folder();
    putFile(root, JSON.stringify({ version: 1, name: 'Shop', environments: [LOCAL, PRODUCTION] }));
    writeFileSync(path.join(root, 'package.json'), '{"engines": {"node": ">=22"}}');
    const project = await service.create({ rootPath: root });
    expect(project).toMatchObject({ name: 'Shop', environments: [LOCAL, PRODUCTION], fileState: 'ok' });
    expect(project.detected.nodeEngines).toBe('>=22');
    expect((await service.create({ rootPath: folder(), name: 'Given' })).name).toBe('Given');
  });

  it('refuses a folder that is taken, missing or not absolute', async () => {
    const root = folder();
    await service.create({ rootPath: root });
    await expect(service.create({ rootPath: root })).rejects.toMatchObject({ code: 'PROJECT_FOLDER_TAKEN' });
    await expect(service.create({ rootPath: `${root}${path.sep}` })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_TAKEN',
    });
    await expect(service.create({ rootPath: goneFolder() })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_MISSING',
    });
    const file = path.join(root, 'file.txt');
    writeFileSync(file, 'x');
    grantProjectFolder(store, file);
    await expect(service.create({ rootPath: file })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_MISSING',
    });
    await expect(service.create({ rootPath: 'relative/path' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('detects a folder without saving anything', async () => {
    const root = folder();
    writeFileSync(path.join(root, 'composer.json'), '{"require": {"laravel/framework": "^11"}}');
    await expect(service.detect(root)).resolves.toMatchObject({ laravel: true });
    await expect(service.detect(goneFolder())).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_MISSING',
    });
    expect(await service.list()).toEqual([]);
  });
});

describe('projects.update', () => {
  it('keeps environments locally while there is no project file', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    const updated = await service.update(project.id, { environments: [LOCAL, PRODUCTION], color: '#336699' });
    expect(updated).toMatchObject({
      environments: [LOCAL, PRODUCTION],
      color: '#336699',
      fileState: 'absent',
    });
    expect(existsSync(projectFilePath(root))).toBe(false);
    expect((await service.get(project.id)).environments).toEqual([LOCAL, PRODUCTION]);
  });

  it('writes environment edits to the project file when it exists, keeping other keys', async () => {
    const root = folder();
    putFile(root, `${JSON.stringify({ code: { a: 1 }, version: 1, environments: [LOCAL] }, null, 2)}\n`);
    const project = await service.create({ rootPath: root });
    await service.update(project.id, { environments: [LOCAL, PRODUCTION] });
    expect(JSON.parse(readFileSync(projectFilePath(root), 'utf8'))).toEqual({
      code: { a: 1 },
      version: 1,
      environments: [LOCAL, PRODUCTION],
    });
  });

  it('refuses environment edits while the project file is invalid, changing nothing', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    putFile(root, '{ broken');
    await expect(
      service.update(project.id, { environments: [LOCAL, PRODUCTION], name: 'x' }),
    ).rejects.toMatchObject({
      code: 'PROJECT_FILE_INVALID',
    });
    expect(readFileSync(projectFilePath(root), 'utf8')).toBe('{ broken');
    expect((await service.get(project.id)).name).toBe('shop');
  });

  it("removes a dropped environment's links", async () => {
    const project = await service.create({ rootPath: folder() });
    await service.update(project.id, { environments: [LOCAL, PRODUCTION] });
    const { id } = store.servers.insert(server);
    await service.link(ref(project.id, 'production', id));
    await service.link(ref(project.id, 'local', id));
    events.sent.length = 0;
    await service.update(project.id, { environments: [LOCAL] });
    expect(store.projectLinks.forProject(project.id)).toEqual([ref(project.id, 'local', id)]);
    expect(changes()).toEqual([
      { projectId: project.id, reason: 'record' },
      { projectId: project.id, reason: 'links' },
    ]);
  });

  it('moves the root to an existing, free folder and detects it again', async () => {
    const project = await service.create({ rootPath: folder() });
    const other = folder('other');
    writeFileSync(path.join(other, 'composer.json'), '{"require": {"php": "^8.3"}}');
    const moved = await service.update(project.id, { rootPath: other });
    expect(moved).toMatchObject({ rootPath: other, missing: false });
    expect(moved.detected.phpConstraint).toBe('^8.3');
    await expect(service.update(project.id, { rootPath: goneFolder() })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_MISSING',
    });
    const taken = (await service.create({ rootPath: folder() })).rootPath;
    await expect(service.update(project.id, { rootPath: taken })).rejects.toMatchObject({
      code: 'PROJECT_FOLDER_TAKEN',
    });
  });

  it('answers NOT_FOUND for an unknown Project', async () => {
    await expect(service.get('nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.update('nope', { name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(() => service.remove('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('projects.remove and projects.writeFile', () => {
  it('removes the record and its links, never the folder or the project file', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    await service.writeFile(project.id);
    const { id } = store.servers.insert(server);
    await service.link(ref(project.id, 'local', id));
    events.sent.length = 0;
    service.remove(project.id);
    expect(store.projects.get(project.id)).toBeNull();
    expect(store.projectLinks.forTarget('shared', 'server', id)).toEqual([]);
    expect(existsSync(projectFilePath(root))).toBe(true);
    expect(changes()).toEqual([{ projectId: project.id, reason: 'removed' }]);
  });

  it('saves the environments and name to the repository, then reads them from the file', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    await service.update(project.id, { environments: [LOCAL, PRODUCTION] });
    events.sent.length = 0;
    const written = await service.writeFile(project.id);
    expect(written).toMatchObject({ fileState: 'ok', fileError: null, environments: [LOCAL, PRODUCTION] });
    expect(JSON.parse(readFileSync(projectFilePath(root), 'utf8'))).toEqual({
      version: 1,
      name: 'shop',
      environments: [LOCAL, PRODUCTION],
    });
    expect(changes()).toEqual([{ projectId: project.id, reason: 'file' }]);
  });
});

const ref = (projectId: string, environmentKey: string, targetId: string): ProjectLinkRef => ({
  projectId,
  environmentKey,
  applet: 'shared',
  kind: 'server',
  targetId,
});

describe('links', () => {
  it('links once, validates known targets and environments, and accepts unknown kinds', async () => {
    const project = await service.create({ rootPath: folder() });
    const { id } = store.servers.insert(server);
    events.sent.length = 0;
    await service.link(ref(project.id, 'local', id));
    await service.link(ref(project.id, 'local', id));
    expect(changes()).toEqual([{ projectId: project.id, reason: 'links' }]);
    await expect(service.link(ref(project.id, 'nope', id))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.link(ref(project.id, 'local', 'gone'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.link({ ...ref(project.id, 'local', 'c1'), applet: 'database', kind: 'connection' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.link(ref('nope', 'local', id))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.link({ ...ref(project.id, 'local', 'pad-1'), applet: 'code', kind: 'scratchpad' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await service.link({ ...ref(project.id, 'local', 'thing-1'), applet: 'later', kind: 'thing' });
  });

  it('resolves links to summaries', async () => {
    const project = await service.create({ rootPath: folder() });
    const { id } = store.servers.insert(server);
    store.connections.save(connectionConfig({ id: 'c1', name: 'shop-db', environment: 'staging' }));
    const pad = store.codeScratchpads.insert({
      name: 'users',
      code: '',
      projectId: null,
      environmentKey: null,
    });
    await service.link(ref(project.id, 'local', id));
    await service.link({ ...ref(project.id, 'local', 'c1'), applet: 'database', kind: 'connection' });
    await service.link({ ...ref(project.id, 'local', pad.id), applet: 'code', kind: 'scratchpad' });
    await service.link({ ...ref(project.id, 'local', 'thing-1'), applet: 'later', kind: 'thing' });
    const resolved = await service.resolve(project.id, 'local');
    expect(resolved.environment).toEqual(LOCAL);
    expect(resolved.project.id).toBe(project.id);
    expect(resolved.links).toEqual([
      { applet: 'shared', kind: 'server', targetId: id, name: 'web-1', environment: 'production' },
      { applet: 'database', kind: 'connection', targetId: 'c1', name: 'shop-db', environment: 'staging' },
      { applet: 'code', kind: 'scratchpad', targetId: pad.id, name: 'users', environment: null },
      { applet: 'later', kind: 'thing', targetId: 'thing-1', name: 'thing-1', environment: null },
    ]);
    await expect(service.resolve(project.id, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('never resolves a dangling link: it is dropped with one links event', async () => {
    const project = await service.create({ rootPath: folder() });
    store.connections.save(connectionConfig({ id: 'c1' }));
    await service.link({ ...ref(project.id, 'local', 'c1'), applet: 'database', kind: 'connection' });
    store.connections.delete('c1');
    events.sent.length = 0;
    expect((await service.resolve(project.id, 'local')).links).toEqual([]);
    expect(store.projectLinks.forProject(project.id)).toEqual([]);
    expect(changes()).toEqual([{ projectId: project.id, reason: 'links' }]);
  });

  it('drops every link to a deleted target, telling each Project once', async () => {
    const a = await service.create({ rootPath: folder() });
    const b = await service.create({ rootPath: folder() });
    await service.update(a.id, { environments: [LOCAL, PRODUCTION] });
    store.connections.save(connectionConfig({ id: 'c1' }));
    const link = { applet: 'database', kind: 'connection', targetId: 'c1' };
    await service.link({ ...link, projectId: a.id, environmentKey: 'local' });
    await service.link({ ...link, projectId: a.id, environmentKey: 'production' });
    await service.link({ ...link, projectId: b.id, environmentKey: 'local' });
    events.sent.length = 0;
    service.targetRemoved('database', 'connection', 'c1');
    expect(store.projectLinks.forTarget('database', 'connection', 'c1')).toEqual([]);
    expect(changes()).toHaveLength(2);
    expect(changes()).toEqual(
      expect.arrayContaining([
        { projectId: a.id, reason: 'links' },
        { projectId: b.id, reason: 'links' },
      ]),
    );
  });

  it('sweeps links to missing connections, Servers and scratchpads at start-up, keeping unknown kinds', async () => {
    const project = await service.create({ rootPath: folder() });
    const { id } = store.servers.insert(server);
    store.connections.save(connectionConfig({ id: 'c1' }));
    const pad = store.codeScratchpads.insert({
      name: 'users',
      code: '',
      projectId: null,
      environmentKey: null,
    });
    await service.link(ref(project.id, 'local', id));
    await service.link({ ...ref(project.id, 'local', 'c1'), applet: 'database', kind: 'connection' });
    await service.link({ ...ref(project.id, 'local', pad.id), applet: 'code', kind: 'scratchpad' });
    await service.link({ ...ref(project.id, 'local', 'thing-1'), applet: 'later', kind: 'thing' });
    store.servers.remove(id);
    store.connections.delete('c1');
    store.codeScratchpads.remove(pad.id);
    service.start();
    expect(store.projectLinks.forProject(project.id).map((l) => l.kind)).toEqual(['thing']);
  });

  it('unlinks, telling windows only when something was removed', async () => {
    const project = await service.create({ rootPath: folder() });
    const { id } = store.servers.insert(server);
    await service.link(ref(project.id, 'local', id));
    events.sent.length = 0;
    service.unlink(ref(project.id, 'local', id));
    service.unlink(ref(project.id, 'local', id));
    expect(changes()).toEqual([{ projectId: project.id, reason: 'links' }]);
    expect(store.projectLinks.forProject(project.id)).toEqual([]);
  });
});

describe('a folder renamed or deleted while open', () => {
  it('reports missing, closes its watchers, and recovers when the folder comes back', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    await activate('w1', project.id);
    expect(service.watching()).toEqual([project.id]);
    renameSync(root, `${root}-moved`);
    await settle();
    expect((await service.get(project.id)).missing).toBe(true);
    expect(changes()).toContainEqual({ projectId: project.id, reason: 'record' });
    expect((await service.list())[0]?.missing).toBe(true);
    renameSync(`${root}-moved`, root);
    expect((await service.get(project.id)).missing).toBe(false);
    events.sent.length = 0;
    writeFileSync(path.join(root, 'package.json'), '{"engines": {"node": "22"}}');
    await settle();
    expect(changes()).toEqual([{ projectId: project.id, reason: 'detected' }]);
    expect((await service.get(project.id)).detected.nodeEngines).toBe('22');
  });
});

describe('a project file edited by hand', () => {
  it('works from the last good copy while invalid, and flips back with one file event', async () => {
    const root = folder();
    putFile(root, JSON.stringify({ version: 1, environments: [LOCAL, PRODUCTION] }, null, 2));
    const project = await service.create({ rootPath: root });
    await activate('w1', project.id);
    await settle(200);
    events.sent.length = 0;

    putFile(root, '{\n  "version": 1,\n  "environments": [\n}\n');
    await settle();
    const broken = await service.get(project.id);
    expect(broken).toMatchObject({ fileState: 'invalid', environments: [LOCAL, PRODUCTION] });
    expect(broken.fileError?.line).toBe(4);
    expect(changes()).toEqual([{ projectId: project.id, reason: 'file' }]);

    events.sent.length = 0;
    putFile(root, JSON.stringify({ version: 1, environments: [LOCAL] }, null, 2));
    await settle();
    expect(changes()).toEqual([{ projectId: project.id, reason: 'file' }]);
    expect(await service.get(project.id)).toMatchObject({
      fileState: 'ok',
      fileError: null,
      environments: [LOCAL],
    });
  });

  it("reports the file's name as fileName: the valid file's, else the last good one's, else null", async () => {
    const root = folder('folder-name');
    putFile(root, JSON.stringify({ version: 1, name: 'shop', environments: [LOCAL] }));
    const project = await service.create({ rootPath: root, name: 'My shop' });
    expect(project).toMatchObject({ name: 'My shop', fileName: 'shop' });
    putFile(root, '{ "version": 1, ');
    expect(await service.get(project.id)).toMatchObject({ fileState: 'invalid', fileName: 'shop' });
    putFile(root, JSON.stringify({ version: 1, environments: [LOCAL] }));
    expect(await service.get(project.id)).toMatchObject({ fileState: 'ok', fileName: null });
    const plain = await service.create({ rootPath: folder('plain') });
    expect(plain.fileName).toBeNull();
  });

  it('falls back to local environments when an invalid file was never good', async () => {
    const root = folder();
    const project = await service.create({ rootPath: root });
    await service.update(project.id, { environments: [LOCAL, PRODUCTION] });
    putFile(root, JSON.stringify({ version: 1, environments: [LOCAL], token: 'x' }));
    const broken = await service.get(project.id);
    expect(broken).toMatchObject({ fileState: 'invalid', environments: [LOCAL, PRODUCTION] });
    expect(broken.fileError?.message).toContain('token');
  });
});

describe('watching', () => {
  it('watches only Projects active in some window, and stops on close', async () => {
    const a = await service.create({ rootPath: folder() });
    const b = await service.create({ rootPath: folder() });
    await activate('w1', a.id);
    await activate('w2', b.id);
    expect(service.watching().sort()).toEqual([a.id, b.id].sort());
    await activate('w2', null);
    expect(service.watching()).toEqual([a.id]);
    service.remove(a.id);
    expect(service.watching()).toEqual([]);
  });

  it('ignores windows saved before Projects existed', () => {
    store.workspace.save({ windowId: 'old' } as unknown as WorkspaceState);
    expect(() => service.syncWatches()).not.toThrow();
    expect(service.watching()).toEqual([]);
  });
});
