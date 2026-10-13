import { stat } from 'node:fs/promises';

import {
  scratchpadFileName,
  suiteError,
  type CodeScratchpad,
  type CodeScratchpadDraft,
  type CodeScratchpadList,
  type CodeScratchpadPatch,
  type CodeSharedScratchpad,
  type ProjectLinkRef,
} from '@suite/contracts';

import type { ProjectsService } from '../../projects/service';
import type { CoreServices } from '../../services';
import { projectRecord } from './project';
import { listShared, sharedExists, sharedFilePath, writeSharedFile } from './shared-files';

// code.scratchpads.* (run-code design §4, §10). A Project scratchpad is also a code/scratchpad link, under its
// environment or else the Project's first; every change to that link tells the Projects involved.

export interface ScratchpadService {
  list(projectId?: string): Promise<CodeScratchpadList>;
  get(id: string): CodeScratchpad;
  create(draft: CodeScratchpadDraft): Promise<CodeScratchpad>;
  update(id: string, patch: CodeScratchpadPatch): Promise<CodeScratchpad>;
  remove(id: string): void;
  saveToRepository(id: string, overwrite: boolean): Promise<{ status: 'written' | 'exists'; path: string }>;
  writeShared(projectId: string, fileName: string, code: string): Promise<CodeSharedScratchpad>;
}

const sameLink = (a: ProjectLinkRef, b: ProjectLinkRef): boolean =>
  a.projectId === b.projectId &&
  a.environmentKey === b.environmentKey &&
  a.applet === b.applet &&
  a.kind === b.kind &&
  a.targetId === b.targetId;

export function createScratchpadService(deps: {
  services: CoreServices;
  projects: ProjectsService;
}): ScratchpadService {
  const { services, projects } = deps;
  const { store, events } = services;

  const scratchpad = (id: string): CodeScratchpad => {
    const found = store.codeScratchpads.get(id);
    if (!found) throw suiteError('NOT_FOUND', `Scratchpad ${id} not found`);
    return found;
  };

  /** The environment the scratchpad's link sits under; NOT_FOUND for an unknown Project or environment. */
  const linkEnvironment = async (
    projectId: string,
    environmentKey: string | null,
  ): Promise<string | null> => {
    const { environments, name } = await projects.get(projectId);
    if (environmentKey === null) return environments[0]?.key ?? null;
    if (!environments.some((e) => e.key === environmentKey))
      throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${name}`);
    return environmentKey;
  };

  const linkOf = async (pad: Pick<CodeScratchpad, 'id' | 'projectId' | 'environmentKey'>) => {
    if (pad.projectId === null) return null;
    const environmentKey = await linkEnvironment(pad.projectId, pad.environmentKey);
    return environmentKey === null
      ? null
      : { projectId: pad.projectId, environmentKey, applet: 'code', kind: 'scratchpad', targetId: pad.id };
  };

  /** Makes the scratchpad's link `next` (null: none); one projects.changed per Project involved when it changed. */
  const syncLink = (id: string, next: ProjectLinkRef | null): void => {
    const before = store.projectLinks.forTarget('code', 'scratchpad', id);
    if (before.length === (next ? 1 : 0) && (!next || before.some((link) => sameLink(link, next)))) return;
    store.projectLinks.removeTarget('code', 'scratchpad', id);
    if (next) store.projectLinks.add(next);
    for (const projectId of new Set([...before, ...(next ? [next] : [])].map((link) => link.projectId)))
      events.broadcast('projects.changed', { projectId, reason: 'links' });
  };

  /** The Project folder, which must exist; PROJECT_FOLDER_MISSING otherwise. */
  const folderOf = async (projectId: string): Promise<string> => {
    const { rootPath } = projectRecord(store, projectId);
    const isFolder = await stat(rootPath).then(
      (info) => info.isDirectory(),
      () => false,
    );
    if (!isFolder) throw suiteError('PROJECT_FOLDER_MISSING', `There is no folder at ${rootPath}`);
    return rootPath;
  };

  return {
    async list(projectId) {
      const record = projectId === undefined ? null : projectRecord(store, projectId);
      return {
        personal: store.codeScratchpads.list(projectId === undefined ? {} : { projectId }),
        shared: record ? await listShared(record.id, record.rootPath) : [],
      };
    },

    get: scratchpad,

    async create(draft) {
      const link = await linkOf({ id: '', ...draft });
      const pad = store.codeScratchpads.insert(draft);
      syncLink(pad.id, link && { ...link, targetId: pad.id });
      return pad;
    },

    async update(id, patch) {
      const current = scratchpad(id);
      const projectId = patch.projectId === undefined ? current.projectId : patch.projectId;
      // Moved out of its Project (or to another), it leaves its environment behind unless the patch names one.
      const environmentKey =
        projectId === null
          ? null
          : patch.environmentKey !== undefined
            ? patch.environmentKey
            : projectId === current.projectId
              ? current.environmentKey
              : null;
      const link = await linkOf({ id, projectId, environmentKey });
      const updated = store.codeScratchpads.update(id, {
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.code === undefined ? {} : { code: patch.code }),
        projectId,
        environmentKey,
      });
      syncLink(id, link);
      return updated;
    },

    remove(id) {
      scratchpad(id);
      store.codeScratchpads.remove(id);
      syncLink(id, null);
    },

    async saveToRepository(id, overwrite) {
      const pad = scratchpad(id);
      if (pad.projectId === null)
        throw suiteError('INVALID_INPUT', 'A global scratchpad has no Project to save into', {
          hint: 'Move it into a Project first.',
        });
      const rootPath = await folderOf(pad.projectId);
      const fileName = scratchpadFileName(pad.name);
      if (!overwrite && (await sharedExists(rootPath, fileName)))
        return { status: 'exists', path: sharedFilePath(rootPath, fileName) };
      const written = await writeSharedFile(pad.projectId, rootPath, fileName, pad.code);
      return { status: 'written', path: written.path };
    },

    async writeShared(projectId, fileName, code) {
      const rootPath = await folderOf(projectId);
      return (await writeSharedFile(projectId, rootPath, fileName, code)).file;
    },
  };
}
