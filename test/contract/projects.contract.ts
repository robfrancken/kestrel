import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ServerDraft } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract, nextEvent } from './_harness';

// projects.* (suite integration design §4.1). Owner: I3 writes these against the mock; I2 removes `mockOnly`.
// The core needs real folders, so each case makes a temp folder; the mock takes any folder under the OS temp folder
// as an empty one.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-contract-project-'));
  dirs.push(dir);
  return dir;
}

const NO_SUCH_FOLDER = '/no/such/folder/suite-contract-project';

/**
 * A folder that doesn't exist. The core checks the choice first (ROB-121), so there it is a folder the user chose that
 * is gone since; the mock answers for any folder under the OS temp folder.
 */
async function goneFolder(core: CoreClient, target: string): Promise<string> {
  if (target === 'mock') return NO_SUCH_FOLDER;
  const dir = await chosenFolder(core, folder());
  rmSync(dir, { recursive: true, force: true });
  return dir;
}

const serverDraft: ServerDraft = {
  name: 'contract-prod',
  host: 'prod.example.com',
  port: 22,
  user: 'deploy',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'production',
  color: null,
  secretPolicy: 'store',
};

/** Gives a Project local and production environments. */
function addProduction(core: CoreClient, projectId: string) {
  return core.projects.update({
    projectId,
    patch: {
      environments: [
        { key: 'local', name: 'Local', tag: 'local' },
        { key: 'production', name: 'Production', tag: 'production' },
      ],
    },
  });
}

contract('projects', ({ test }) => {
  test(
    'creates, lists, gets and removes a Project',
    async ({ core }) => {
      const rootPath = await chosenFolder(core, folder());
      const project = await core.projects.create({ rootPath });
      expect(project).toMatchObject({
        name: path.basename(rootPath),
        rootPath,
        color: null,
        environments: [{ key: 'local', name: 'Local', tag: 'local' }],
        missing: false,
        fileState: 'absent',
        fileError: null,
      });
      expect((await core.projects.list()).map((p) => p.id)).toContain(project.id);
      expect(await core.projects.get({ projectId: project.id })).toEqual(project);
      await core.projects.remove({ projectId: project.id });
      await expect(core.projects.get({ projectId: project.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    {},
  );

  test(
    'detect says whether the folder has a project file before a Project is created',
    async ({ core }) => {
      const rootPath = await chosenFolder(core, folder());
      expect(await core.projects.detect({ rootPath })).toMatchObject({ fileState: 'absent' });
      const project = await core.projects.create({ rootPath });
      await core.projects.writeFile({ projectId: project.id });
      await core.projects.remove({ projectId: project.id });
      expect(await core.projects.detect({ rootPath })).toMatchObject({ fileState: 'ok' });
    },
    {},
  );

  test(
    'refuses a folder another Project uses, or one that does not exist',
    async ({ core, target }) => {
      const rootPath = await chosenFolder(core, folder());
      await core.projects.create({ rootPath, name: 'first' });
      await expect(core.projects.create({ rootPath })).rejects.toMatchObject({
        code: 'PROJECT_FOLDER_TAKEN',
      });
      const gone = await goneFolder(core, target);
      await expect(core.projects.create({ rootPath: gone })).rejects.toMatchObject({
        code: 'PROJECT_FOLDER_MISSING',
      });
      await expect(core.projects.detect({ rootPath: gone })).rejects.toMatchObject({
        code: 'PROJECT_FOLDER_MISSING',
      });
    },
    {},
  );

  test(
    'updates environments and tells every window',
    async ({ core, openWindow }) => {
      const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      const other = openWindow('other');
      const seen = nextEvent(other, 'projects.changed');
      const updated = await addProduction(core, project.id);
      expect(updated.environments.map((e) => e.key)).toEqual(['local', 'production']);
      expect((await seen).projectId).toBe(project.id);
    },
    {},
  );

  test(
    'links a Server, resolves it, and unlinks it',
    async ({ core, openWindow }) => {
      const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      await addProduction(core, project.id);
      const server = await core.servers.create({ draft: serverDraft });
      const ref = {
        projectId: project.id,
        environmentKey: 'production',
        applet: 'shared',
        kind: 'server',
        targetId: server.id,
      };
      const other = openWindow('other');
      const linked = nextEvent(other, 'projects.changed');
      await core.projects.link(ref);
      expect(await linked).toEqual({ projectId: project.id, reason: 'links' });
      const resolved = await core.projects.resolve({ projectId: project.id, environmentKey: 'production' });
      expect(resolved.environment).toEqual({ key: 'production', name: 'Production', tag: 'production' });
      expect(resolved.links).toEqual([
        {
          applet: 'shared',
          kind: 'server',
          targetId: server.id,
          name: 'contract-prod',
          environment: 'production',
        },
      ]);
      await core.projects.unlink(ref);
      expect(
        (await core.projects.resolve({ projectId: project.id, environmentKey: 'production' })).links,
      ).toEqual([]);
    },
    {},
  );

  test(
    'refuses to remove a linked Server with SERVER_IN_USE',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      await addProduction(core, project.id);
      const server = await core.servers.create({ draft: serverDraft });
      await core.projects.link({
        projectId: project.id,
        environmentKey: 'production',
        applet: 'shared',
        kind: 'server',
        targetId: server.id,
      });
      await expect(core.servers.remove({ id: server.id })).rejects.toMatchObject({
        code: 'SERVER_IN_USE',
        data: {
          uses: [
            {
              kind: 'projectLink',
              projectId: project.id,
              projectName: project.name,
              environmentKey: 'production',
            },
          ],
        },
      });
    },
    {},
  );

  test(
    'answers NOT_FOUND for an unknown environment or link target',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      await expect(
        core.projects.resolve({ projectId: project.id, environmentKey: 'nope' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        core.projects.link({
          projectId: project.id,
          environmentKey: 'local',
          applet: 'shared',
          kind: 'server',
          targetId: 'no-such-server',
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    {},
  );

  test(
    'saves the project file, after which the Project reads it',
    async ({ core }) => {
      const project = await core.projects.create({ rootPath: await chosenFolder(core, folder()) });
      expect((await core.projects.writeFile({ projectId: project.id })).fileState).toBe('ok');
      expect(await core.projects.get({ projectId: project.id })).toMatchObject({
        fileState: 'ok',
        fileError: null,
        environments: project.environments,
      });
    },
    {},
  );
});
