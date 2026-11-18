import { defineMockHandlers } from '../runtime/define';
import { applySnapshot, listSnapshots, planSnapshot, snapshotDiff } from '../runtime/snapshots';

// snapshots.* (capture and snapshot design §16.2): restorable snapshots, restores, masked clones and step diffs.

export default defineMockHandlers({
  'snapshots.list': (filter, { mock }) => listSnapshots(mock, filter),
  'snapshots.plan': (action, { mock }) => planSnapshot(mock, action),
  'snapshots.apply': ({ planId }, { mock, origin }) => applySnapshot(mock, planId, origin),
  'snapshots.diff.get': ({ diffId }) => snapshotDiff(diffId),
});
