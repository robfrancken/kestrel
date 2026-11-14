import path from 'node:path';

import { suiteError } from '@suite/contracts';

import { savedGrantsOf } from '#core/files';
import { programApprover } from '#core/programs/approve';
import { discoverRuntimes } from '#core/runtimes';
import { defineHandlers } from '#core/server/handlers';
import { classNames } from '../class-names';
import { codeRuntimes, detectCode } from '../detect';
import { projectRecord } from '../project';

// code.detect and code.classNames (run-code design §5, §10). Both only read files and ask php for its version; the
// PHP setting asks on the calling window first (ROB-121). code.runtimes (B9) is the PHP picker's list, Lerd's wrapper
// among it: discovery's, shared with sites.runtimes, so it runs no wrapper.

export default defineHandlers({
  'code.detect': async ({ projectId, path: folder }, { services, origin, signal }) => {
    if (folder !== undefined && !path.isAbsolute(folder))
      throw suiteError('INVALID_INPUT', 'A folder to detect must be an absolute path');
    // ROB-121: a Project's stored root is trusted; a folder the caller names must be one the user chose.
    if (projectId === undefined && folder !== undefined)
      await savedGrantsOf(services).require('project', folder);
    const root =
      projectId !== undefined ? projectRecord(services.store, projectId).rootPath : (folder ?? null);
    const approve = programApprover({ windowId: origin.windowId, signal }, services);
    return detectCode(root, services.store.settings.get(), approve);
  },
  'code.runtimes': async ({ refresh }) => ({
    php: codeRuntimes((await discoverRuntimes(refresh === undefined ? {} : { refresh })).php),
  }),
  'code.classNames': ({ projectId }, { services }) =>
    classNames(projectRecord(services.store, projectId).rootPath),
});
