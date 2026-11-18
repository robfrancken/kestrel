import { suiteError, type Project, type ProjectLinkRef, type Server } from '@suite/contracts';

import { FAKE_FOLDERS, NO_FACTS, type FakeFolder, type ReadResultLike } from '../fixtures/projects';
import type { MockState } from './state';

// Projects in the mock core (suite integration design §3, §4.6): what is stored, and what a folder looks like to the
// fake detector.

/** What the mock stores for a Project; `missing`, the file state and file environments come from its folder. */
export type ProjectRecord = Pick<Project, 'id' | 'name' | 'rootPath' | 'color' | 'environments' | 'detected'>;

const trimSeparators = (path: string): string => path.replace(/[\\/]+$/, '');

/** The OS temp folders, so contract cases can use the real temp folders they create for the core. */
function tempRoots(): string[] {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  return [env.TMPDIR, env.TEMP, env.TMP, '/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
    .filter((root): root is string => typeof root === 'string' && root !== '')
    .map(trimSeparators);
}

const isUnder = (path: string, root: string): boolean =>
  path.length > root.length + 1 && path.startsWith(root) && /[\\/]/.test(path.charAt(root.length));

/** The fake folder at `rootPath`: a fixture folder, or an empty folder anywhere under the OS temp folder. */
export function fakeFolder(rootPath: string): FakeFolder | undefined {
  const path = trimSeparators(rootPath);
  const fixture = FAKE_FOLDERS.find((folder) => folder.rootPath === path);
  if (fixture) return fixture;
  return tempRoots().some((root) => isUnder(path, root))
    ? { rootPath: path, facts: NO_FACTS, file: { state: 'absent' } }
    : undefined;
}

/** The folder at `rootPath`, or PROJECT_FOLDER_MISSING. */
export function existingFolder(rootPath: string): FakeFolder {
  const folder = fakeFolder(rootPath);
  if (!folder) throw suiteError('PROJECT_FOLDER_MISSING', `There is no folder at ${rootPath}`);
  return folder;
}

/** The folder's project file: one projects.writeFile wrote wins over the fixture's. */
export function readProjectFile(mock: MockState, folder: FakeFolder): ReadResultLike {
  const written = mock.projectFiles.get(folder.rootPath);
  return written ? { state: 'ok', file: written } : folder.file;
}

export function folderName(rootPath: string): string {
  return trimSeparators(rootPath).split(/[\\/]/).pop() || rootPath;
}

/** The project file under `rootPath`; a missing folder has none. */
export function projectFileAt(mock: MockState, rootPath: string): ReadResultLike {
  const folder = fakeFolder(rootPath);
  return folder ? readProjectFile(mock, folder) : { state: 'absent' };
}

/** The Project as the API returns it. */
export function projectView(mock: MockState, record: ProjectRecord): Project {
  const folder = fakeFolder(record.rootPath);
  const file = projectFileAt(mock, record.rootPath);
  return structuredClone({
    ...record,
    environments: file.state === 'ok' ? file.file.environments : record.environments,
    detected: folder?.facts ?? record.detected,
    missing: !folder,
    fileState: file.state,
    fileError: file.state === 'invalid' ? { message: file.message, line: file.line } : null,
    // The mock's files are fixtures: there is no last valid copy to fall back to.
    fileName: file.state === 'ok' ? (file.file.name ?? null) : null,
  });
}

export function projectRecord(mock: MockState, projectId: string): ProjectRecord {
  const record = mock.projectRecords.get(projectId);
  if (!record) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  return record;
}

/** The name and tag of a link's target; undefined when a known kind's target is gone, null for kinds the core doesn't know. */
export function linkTarget(
  mock: MockState,
  link: Pick<ProjectLinkRef, 'applet' | 'kind' | 'targetId'>,
): { name: string; environment: Project['environments'][number]['tag'] | null } | undefined | null {
  if (link.applet === 'database' && link.kind === 'connection') {
    const connection = mock.connections.get(link.targetId);
    return connection && { name: connection.name, environment: connection.environment };
  }
  if (link.applet === 'shared' && link.kind === 'server') {
    const server = mock.savedServers.get(link.targetId);
    return server && { name: server.name, environment: server.environment };
  }
  if (link.applet === 'code' && link.kind === 'scratchpad') {
    const scratchpad = mock.codeScratchpads.get(link.targetId);
    return scratchpad && { name: scratchpad.name, environment: null };
  }
  const resolve = mock.linkTargets.get(`${link.applet}/${link.kind}`);
  if (resolve) {
    const target = resolve(link.targetId);
    return target && { name: target.name, environment: null };
  }
  return null;
}

/** The Project environments a database connection is linked to (`database/connection` links). */
export const connectionLinks = (mock: MockState, connectionId: string): ProjectLinkRef[] =>
  mock.projectLinks.filter(
    (l) => l.applet === 'database' && l.kind === 'connection' && l.targetId === connectionId,
  );

/** The saved Servers linked to a Project environment (`shared/server` links). */
export function linkedServers(mock: MockState, projectId: string, environmentKey: string): Server[] {
  return mock.projectLinks.flatMap((link) => {
    const server =
      link.projectId === projectId &&
      link.environmentKey === environmentKey &&
      link.applet === 'shared' &&
      link.kind === 'server'
        ? mock.savedServers.get(link.targetId)
        : undefined;
    return server ? [server] : [];
  });
}

export const sameLink = (a: ProjectLinkRef, b: ProjectLinkRef): boolean =>
  a.projectId === b.projectId &&
  a.environmentKey === b.environmentKey &&
  a.applet === b.applet &&
  a.kind === b.kind &&
  a.targetId === b.targetId;

/** Removes the links `drop` selects, then persists and sends `projects.changed { reason: 'links' }` per Project. */
export function removeLinks(mock: MockState, drop: (link: ProjectLinkRef) => boolean): void {
  const changed = new Set(mock.projectLinks.filter(drop).map((link) => link.projectId));
  if (changed.size === 0) return;
  mock.projectLinks = mock.projectLinks.filter((link) => !drop(link));
  mock.persist('projects');
  for (const projectId of changed) mock.events.broadcast('projects.changed', { projectId, reason: 'links' });
}
