import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { savedGrantsOf } from '#core/files';
import { defineHandlers } from '#core/server/handlers';
import { classNames } from '../class-names';
import { detectCode } from '../detect';
import { projectRecord } from '../project';

// code.detect and code.classNames (run-code design §5, §10). Both only read files and ask php for its version.

export default defineHandlers({
  'code.detect': async ({ projectId, path: folder }, { services }) => {
    if (folder !== undefined && !path.isAbsolute(folder))
      throw suiteError('INVALID_INPUT', 'A folder to detect must be an absolute path');
    // ROB-121: a Project's stored root is trusted; a folder the caller names must be one the user chose.
    if (projectId === undefined && folder !== undefined)
      await savedGrantsOf(services).require('project', folder);
    const root =
      projectId !== undefined ? projectRecord(services.store, projectId).rootPath : (folder ?? null);
    return detectCode(root, services.store.settings.get());
  },
  'code.classNames': ({ projectId }, { services }) =>
    classNames(projectRecord(services.store, projectId).rootPath),
});
