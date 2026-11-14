import { defineHandlers } from '#core/server/handlers';
import { keptDiff } from '#core/snapshots/api';
import { snapshotsOf } from '#core/snapshots/service';

// snapshots.* (capture and snapshot design §16.2, 2.34.0): the engine in WP 13.19a (snapshots, restores and removes,
// one plan each, applied as a job), rows and the step diff in 13.19b (snapshots/api.ts).

export default {
  ...defineHandlers({
    'snapshots.list': (params, { services }) => Promise.resolve(snapshotsOf(services).list(params)),
    'snapshots.plan': (action, { services, origin, signal }) =>
      snapshotsOf(services).plan(action, origin, signal),
    'snapshots.apply': (params, { services, origin, signal }) =>
      snapshotsOf(services).apply(params, origin, signal),
    // A step diff the core made (SnapshotsApi.diff), kept for a day.
    'snapshots.diff.get': ({ diffId }, { services }) => Promise.resolve(keptDiff(services, diffId)),
  }),
};
