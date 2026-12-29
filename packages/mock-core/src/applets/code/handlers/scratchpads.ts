import { scratchpadFileName, suiteError, type CodeScratchpad } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { existingFolder, projectRecord } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import {
  asPhpFile,
  CODE_SLICE,
  scratchpad,
  scratchpadEnvironment,
  sharedFileExists,
  sharedPath,
  sharedScratchpads,
  syncScratchpadLink,
  writeSharedFile,
} from '../scratchpads';
import { forgetScratchpad } from '../history';

// code.scratchpads.* (run-code design §4, §5, §10): the same rules, links and events as the core.

/** Checks that a scratchpad's Project and environment exist (NOT_FOUND otherwise). */
function checkPlace(mock: MockState, place: Pick<CodeScratchpad, 'projectId' | 'environmentKey'>): void {
  if (place.projectId !== null) scratchpadEnvironment(mock, place.projectId, place.environmentKey);
}

function saved(mock: MockState, pad: CodeScratchpad): CodeScratchpad {
  mock.codeScratchpads.set(pad.id, pad);
  mock.persist(CODE_SLICE);
  syncScratchpadLink(mock, pad.id, pad);
  return structuredClone(pad);
}

export default defineMockHandlers({
  'code.scratchpads.list': ({ projectId }, { mock }) => {
    const record = projectId === undefined ? null : projectRecord(mock, projectId);
    const personal = [...mock.codeScratchpads.values()]
      .filter((pad) => pad.projectId === null || pad.projectId === projectId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return structuredClone({ personal, shared: record ? sharedScratchpads(mock, record) : [] });
  },
  'code.scratchpads.get': ({ id }, { mock }) => structuredClone(scratchpad(mock, id)),
  'code.scratchpads.create': ({ draft }, { mock }) => {
    checkPlace(mock, draft);
    const now = mock.iso();
    return saved(mock, { id: mock.id(), ...draft, createdAt: now, updatedAt: now });
  },
  'code.scratchpads.update': ({ id, patch }, { mock }) => {
    const current = scratchpad(mock, id);
    const projectId = patch.projectId === undefined ? current.projectId : patch.projectId;
    // A scratchpad moved out of its Project (or to another) leaves its environment behind unless the patch names one.
    const environmentKey =
      projectId === null
        ? null
        : patch.environmentKey !== undefined
          ? patch.environmentKey
          : projectId === current.projectId
            ? current.environmentKey
            : null;
    const next: CodeScratchpad = {
      ...current,
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.code === undefined ? {} : { code: patch.code }),
      projectId,
      environmentKey,
      updatedAt: mock.iso(),
    };
    checkPlace(mock, next);
    return saved(mock, next);
  },
  'code.scratchpads.remove': ({ id }, { mock }) => {
    scratchpad(mock, id);
    mock.codeScratchpads.delete(id);
    mock.persist(CODE_SLICE);
    syncScratchpadLink(mock, id, null);
    forgetScratchpad(mock, id);
  },
  'code.scratchpads.saveToRepository': ({ id, overwrite }, { mock }) => {
    const pad = scratchpad(mock, id);
    if (pad.projectId === null)
      throw suiteError('INVALID_INPUT', 'A global scratchpad has no Project to save into', {
        hint: 'Move the scratchpad to a Project first.',
      });
    const record = projectRecord(mock, pad.projectId);
    existingFolder(record.rootPath);
    const fileName = scratchpadFileName(pad.name);
    const path = sharedPath(record.rootPath, fileName);
    if (!overwrite && sharedFileExists(mock, record.rootPath, fileName)) return { status: 'exists', path };
    writeSharedFile(mock, record, fileName, asPhpFile(pad.code));
    return { status: 'written', path };
  },
  'code.scratchpads.writeShared': ({ projectId, fileName, code }, { mock }) => {
    const record = projectRecord(mock, projectId);
    existingFolder(record.rootPath);
    return writeSharedFile(mock, record, fileName, code);
  },
});
