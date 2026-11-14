import type { MonitorAlert } from '@suite/contracts';

import { defineMcpSources, type ProjectMonitor } from '#core/mcp-bridge/sources';
import { errorOrder, logCursor, type MonitorApi } from './api';
import { monitorService } from './instance';

// Server observability (WP 16.25): what the monitor lends the MCP bridge, which finds this file by its name: the
// records of the watched Servers linked to one Project, through the monitor's own reads, so an agent gets what the app
// shows. Nothing here opens a session or changes a record. The monitor service starts with the first call if no window
// has started it, as a window's first monitor.* call does, and goes on checking the Servers the user watches.

/** The monitor's reads this file uses. */
export type MonitorReads = Pick<MonitorApi, 'list' | 'alerts' | 'errors' | 'search' | 'sources'>;

/** The monitor store's order: newest first, then the larger id. */
const newestFirst = (a: MonitorAlert, b: MonitorAlert): number =>
  b.openedAt.localeCompare(a.openedAt) || (a.alertId < b.alertId ? 1 : a.alertId > b.alertId ? -1 : 0);

export function projectMonitor(reads: MonitorReads, projectId: string): ProjectMonitor {
  const servers = () =>
    reads.list().watched.filter((server) => server.links.some((link) => link.projectId === projectId));
  /** `serverIds` that are the Project's watched Servers. */
  const own = (serverIds: readonly string[]): string[] => {
    const ids = new Set(servers().map((server) => server.serverId));
    return serverIds.filter((serverId) => ids.has(serverId));
  };

  return {
    servers,

    // Each Server's first page, then the newest of them all: a monitor page (100) holds more than a bridge page.
    alerts: ({ serverIds, state, limit }) =>
      own(serverIds)
        .flatMap((serverId) => reads.alerts({ serverId, state }).alerts)
        .sort(newestFirst)
        .slice(0, limit),

    errorGroups: ({ serverIds, status, sort, limit }) =>
      own(serverIds)
        .flatMap((serverId) => reads.errors({ serverId, status, sort }).groups)
        .sort(errorOrder(sort))
        .slice(0, limit),

    logs(serverId, { filter, cursor, limit }) {
      if (own([serverId]).length === 0) return { lines: [], nextCursor: null };
      const page = reads.search({ serverId, filter, cursor, limit });
      const kinds = new Map(reads.sources({ serverId }).map((source) => [source.id, source.kind]));
      return {
        lines: page.entries.map((entry) => ({ entry, kind: kinds.get(entry.sourceId) ?? 'generic' })),
        nextCursor: page.nextCursor,
      };
    },

    cursorAfter: logCursor,
  };
}

export default defineMcpSources({
  monitor: (core, projectId) => projectMonitor(monitorService(core), projectId),
});
