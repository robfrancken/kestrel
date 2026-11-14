import type { MonitorErrorGroup, MonitorErrorSort } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import type { MockState } from '#mock-core/runtime/state';
import { errorsChanged, serverChanged } from '../activity';
import { monitorStore } from '../store';
import { groupSummary, notFound, pageOf, watchedOf } from '../views';

// monitor.errors.* in the mock (monitor applet design §4.5, MON-12): error lines grouped by fingerprint, across the
// watched servers or one of them; a resolved group that recurs comes back regressed (activity.ts).

const PAGE = 50;

const SORTS: Record<MonitorErrorSort, (a: MonitorErrorGroup, b: MonitorErrorGroup) => number> = {
  lastSeen: (a, b) => Date.parse(b.lastSeen) - Date.parse(a.lastSeen),
  firstSeen: (a, b) => Date.parse(b.firstSeen) - Date.parse(a.firstSeen),
  count: (a, b) => b.count - a.count,
};

/** The group by id, on any watched server. */
function groupOf(mock: MockState, groupId: string): MonitorErrorGroup {
  for (const watched of monitorStore(mock).watched.values()) {
    const group = watched.read?.groups.get(groupId);
    if (group) return group;
  }
  return notFound('error group', groupId);
}

export default defineMockHandlers({
  'monitor.errors.list': ({ serverId, status, sort, cursor }, { mock }) => {
    const servers =
      serverId === undefined ? [...monitorStore(mock).watched.values()] : [watchedOf(mock, serverId).watched];
    const groups = servers
      .flatMap((watched) => [...(watched.read?.groups.values() ?? [])])
      .filter((group) => status === undefined || group.status === status)
      .sort(SORTS[sort ?? 'lastSeen']);
    const { page, nextCursor } = pageOf(groups, cursor, PAGE);
    return { groups: page.map(groupSummary), nextCursor };
  },

  'monitor.errors.get': ({ groupId }, { mock }) => structuredClone(groupOf(mock, groupId)),

  'monitor.errors.setStatus': ({ groupId, status }, { mock }) => {
    const group = groupOf(mock, groupId);
    group.status = status;
    // Regressed is about a recurrence after Resolve: a new status starts it over.
    group.regressedAt = null;
    errorsChanged(mock, group.serverId, [groupId]);
    serverChanged(mock, group.serverId);
  },
});
