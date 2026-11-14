import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { watchedOf } from '../views';

// monitor.updates.get in the mock (monitor applet design §4.4 "Updates and the kernel"): what the server's own tools
// said at the last updates check. Phase 1 changes nothing: `copyCommand` is the line for the user to run.

export default defineMockHandlers({
  'monitor.updates.get': ({ serverId }, { mock }) => {
    const { watched, server } = watchedOf(mock, serverId);
    if (!watched.read)
      throw suiteError('NOT_FOUND', `${server.name} has no updates read yet: its first check is running`);
    return structuredClone(watched.read.updates);
  },
});
