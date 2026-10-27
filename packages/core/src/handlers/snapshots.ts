import { pendingHandlers } from '#core/server/handlers';

// snapshots.* (capture and snapshot design §16.2, 2.34.0): the engine in WP 13.19a, rows and the step diff in 13.19b.

export default {
  ...pendingHandlers('13.19a', ['snapshots.list', 'snapshots.plan', 'snapshots.apply']),
  ...pendingHandlers('13.19b', ['snapshots.diff.get']),
};
