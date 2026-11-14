import { suiteError, type ProjectEnvironment } from '@suite/contracts';

import type { ReadResultLike } from '../fixtures/projects';

import { defineMockHandlers } from '../runtime/define';
import {
  existingFolder,
  folderName,
  linkTarget,
  projectFileAt,
  projectRecord,
  projectView,
  readProjectFile,
  removeLinks,
  sameLink,
  type ProjectRecord,
} from '../runtime/projects';
import type { MockState } from '../runtime/state';

// projects.* (suite integration design §4.1, §4.6): the same rules and events as the core, on fake folders.

const DEFAULT_ENVIRONMENTS: ProjectEnvironment[] = [{ key: 'local', name: 'Local', tag: 'local' }];

function changed(mock: MockState, projectId: string, reason: 'record' | 'file' | 'removed' | 'links'): void {
  mock.persist('projects');
  mock.events.broadcast('projects.changed', { projectId, reason });
}

function refuseTaken(mock: MockState, rootPath: string, self?: string): void {
  const owner = [...mock.projectRecords.values()].find((p) => p.rootPath === rootPath && p.id !== self);
  if (owner)
    throw suiteError('PROJECT_FOLDER_TAKEN', `The Project "${owner.name}" already uses ${rootPath}`, {
      data: { projectId: owner.id },
    });
}

/** The project file under `rootPath`, refusing an invalid one so an edit never replaces it. */
function writableFile(mock: MockState, rootPath: string): Exclude<ReadResultLike, { state: 'invalid' }> {
  const file = projectFileAt(mock, rootPath);
  if (file.state === 'invalid')
    throw suiteError('PROJECT_FILE_INVALID', file.message, {
      hint: 'Fix the project file first, so your edits don’t replace it.',
      data: { line: file.line },
    });
  return file;
}

function environmentOf(mock: MockState, projectId: string, environmentKey: string) {
  const project = projectView(mock, projectRecord(mock, projectId));
  const environment = project.environments.find((e) => e.key === environmentKey);
  if (!environment)
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  return { project, environment };
}

export default defineMockHandlers({
  'projects.list': (_params, { mock }) =>
    [...mock.projectRecords.values()]
      .map((record) => projectView(mock, record))
      .sort((a, b) => a.name.localeCompare(b.name)),
  'projects.get': ({ projectId }, { mock }) => projectView(mock, projectRecord(mock, projectId)),
  'projects.detect': ({ rootPath }, { mock }) => {
    const folder = existingFolder(rootPath);
    return { ...structuredClone(folder.facts), fileState: readProjectFile(mock, folder).state };
  },
  'projects.create': ({ rootPath, name }, { mock }) => {
    const folder = existingFolder(rootPath);
    refuseTaken(mock, folder.rootPath);
    const file = readProjectFile(mock, folder);
    const record: ProjectRecord = {
      id: mock.id(),
      name: name ?? (file.state === 'ok' ? file.file.name : undefined) ?? folderName(folder.rootPath),
      rootPath: folder.rootPath,
      color: null,
      environments: structuredClone(file.state === 'ok' ? file.file.environments : DEFAULT_ENVIRONMENTS),
      detected: structuredClone(folder.facts),
    };
    mock.projectRecords.set(record.id, record);
    changed(mock, record.id, 'record');
    return projectView(mock, record);
  },
  'projects.update': ({ projectId, patch }, { mock }) => {
    const record = projectRecord(mock, projectId);
    let rootPath = record.rootPath;
    let detected = record.detected;
    if (patch.rootPath !== undefined) {
      const folder = existingFolder(patch.rootPath);
      refuseTaken(mock, folder.rootPath, projectId);
      rootPath = folder.rootPath;
      detected = structuredClone(folder.facts);
    }
    const { environments } = patch;
    let removedKeys: string[] = [];
    if (environments !== undefined) {
      const file = writableFile(mock, rootPath);
      const keep = new Set(environments.map((e) => e.key));
      removedKeys = projectView(mock, { ...record, rootPath })
        .environments.map((e) => e.key)
        .filter((key) => !keep.has(key));
      if (file.state === 'ok') mock.projectFiles.set(rootPath, { ...file.file, environments });
    }
    Object.assign(record, {
      rootPath,
      detected,
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.color === undefined ? {} : { color: patch.color }),
      ...(environments === undefined ? {} : { environments: structuredClone(environments) }),
    });
    changed(mock, projectId, 'record');
    removeLinks(mock, (link) => link.projectId === projectId && removedKeys.includes(link.environmentKey));
    return projectView(mock, record);
  },
  'projects.remove': ({ projectId }, { mock }) => {
    projectRecord(mock, projectId);
    mock.projectRecords.delete(projectId);
    mock.projectLinks = mock.projectLinks.filter((link) => link.projectId !== projectId);
    changed(mock, projectId, 'removed');
  },
  'projects.writeFile': ({ projectId }, { mock }) => {
    const record = projectRecord(mock, projectId);
    existingFolder(record.rootPath);
    const file = writableFile(mock, record.rootPath);
    const { environments } = projectView(mock, record);
    mock.projectFiles.set(record.rootPath, {
      ...(file.state === 'ok' ? file.file : { version: 1 }),
      name: record.name,
      environments,
    });
    changed(mock, projectId, 'file');
    return projectView(mock, record);
  },
  'projects.link': (ref, { mock }) => {
    environmentOf(mock, ref.projectId, ref.environmentKey);
    if (linkTarget(mock, ref) === undefined)
      throw suiteError('NOT_FOUND', `${ref.applet}/${ref.kind} ${ref.targetId} not found`);
    if (mock.projectLinks.some((link) => sameLink(link, ref))) return;
    mock.projectLinks.push(structuredClone(ref));
    changed(mock, ref.projectId, 'links');
  },
  'projects.unlink': (ref, { mock }) => {
    projectRecord(mock, ref.projectId);
    removeLinks(mock, (link) => sameLink(link, ref));
  },
  'projects.resolve': ({ projectId, environmentKey }, { mock }) => {
    const { project, environment } = environmentOf(mock, projectId, environmentKey);
    const mine = mock.projectLinks.filter(
      (l) => l.projectId === projectId && l.environmentKey === environmentKey,
    );
    // A link whose target is gone is dropped, never returned (§3.4).
    removeLinks(mock, (link) => mine.includes(link) && linkTarget(mock, link) === undefined);
    const links = mine.flatMap(({ applet, kind, targetId }) => {
      const target = linkTarget(mock, { applet, kind, targetId });
      if (target === undefined) return [];
      return [
        { applet, kind, targetId, name: target?.name ?? targetId, environment: target?.environment ?? null },
      ];
    });
    return { project, environment, links };
  },
});
