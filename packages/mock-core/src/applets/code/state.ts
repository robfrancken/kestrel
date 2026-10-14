import { CodeScratchpadSchema, CodeSharedScratchpadSchema } from '@suite/contracts';

import { arrayOf, objectOf, stringValue } from '#mock-core/runtime/persist';
import type { MockAppletSetup } from '#mock-core/runtime/state';
import { seedCode, seedSharedFiles } from './fixtures';
import { CODE_SLICE } from './scratchpads';

// The code applet's persisted slice: scratchpads and the shared files written into fake folders, restored from storage
// on a reload, else the folders' files plus the `code` scenario's scratchpads.

const CodeSliceSchema = objectOf({
  scratchpads: CodeScratchpadSchema.array(),
  shared: arrayOf(
    objectOf({
      rootPath: stringValue,
      files: CodeSharedScratchpadSchema.pick({ fileName: true, code: true, updatedAt: true }).array(),
    }),
  ),
});

const setupCode: MockAppletSetup = (mock) => {
  const saved = mock.appletSlice(CODE_SLICE, CodeSliceSchema, () => ({
    scratchpads: [...mock.codeScratchpads.values()],
    shared: [...mock.codeSharedFiles].map(([rootPath, files]) => ({
      rootPath,
      files: [...files].map(([fileName, file]) => ({ fileName, ...file })),
    })),
  }));
  if (!saved) {
    seedSharedFiles(mock);
    if (mock.scenario.code) seedCode(mock);
    return;
  }
  for (const pad of saved.scratchpads) mock.codeScratchpads.set(pad.id, pad);
  for (const { rootPath, files } of saved.shared)
    mock.codeSharedFiles.set(
      rootPath,
      new Map(files.map(({ fileName, code, updatedAt }) => [fileName, { code, updatedAt }])),
    );
};

export default setupCode;
