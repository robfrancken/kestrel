import { suiteError } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyPlan, planUpdates } from '../upkeep';
import { watchedOf } from '../views';

// monitor.updates.* in the mock (monitor applet design §4.4 "Updates and the kernel", §4.9): what the server's own
// tools said at the last updates check, and Phase 3's plan and apply of exactly the planned versions (2.61.0).

export default defineMockHandlers({
  'monitor.updates.get': ({ serverId }, { mock }) => {
    const { watched, server } = watchedOf(mock, serverId);
    if (!watched.read)
      throw suiteError('NOT_FOUND', `${server.name} has no updates read yet: its first check is running`);
    return structuredClone(watched.read.updates);
  },
  'monitor.updates.plan': ({ serverId, packages }, { mock }) => planUpdates(mock, serverId, packages),
  'monitor.updates.apply': (params, { mock, origin, signal }) => applyPlan(mock, params, origin, signal),
});
