import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { defineHandlers } from '../../../server/handlers';
import { classNames } from '../class-names';
import { detectCode } from '../detect';
import { projectRecord } from '../project';

// code.detect and code.classNames (run-code design §5, §10). Both only read files and ask php for its version.

export default defineHandlers({
  'code.detect': ({ projectId, path: folder }, { services }) => {
    if (folder !== undefined && !path.isAbsolute(folder))
      throw suiteError('INVALID_INPUT', 'A folder to detect must be an absolute path');
    const root =
      projectId !== undefined ? projectRecord(services.store, projectId).rootPath : (folder ?? null);
    return detectCode(root, services.store.settings.get());
  },
  'code.classNames': ({ projectId }, { services }) =>
    classNames(projectRecord(services.store, projectId).rootPath),
});
