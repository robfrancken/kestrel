import { MONITOR_LOG_PAGE_MAX, type MonitorLogEntry, type MonitorLogFilter } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import { follow, serverChanged } from '../activity';
import { monitorStore, nextId } from '../store';
import { accessOf, loginOf, notFound, pageOf, refused, sourcesOf, timeOf, watchedOf } from '../views';

// monitor.logs.* in the mock (monitor applet design §4.4–§4.5, MON-7 to MON-11): the sources the checks found and the
// ones the user added, the stored lines (already redacted) newest first, and live lines while a window follows them.

/** Paths that aren't log files: kernel and device interfaces (INVALID_INPUT unsafeLogPath). */
const UNUSUAL = /^\/(?:proc|sys|dev|run)(?:\/|$)/;
const PAGE = 100;

/** Whether a line matches the filter; `text` is a set of terms, every one of which must appear (§4.13). */
function matches(entry: MonitorLogEntry, filter: MonitorLogFilter, from: number, to: number): boolean {
  if (filter.sourceIds && !filter.sourceIds.includes(entry.sourceId)) return false;
  if (filter.minLevel !== undefined && entry.level < filter.minLevel) return false;
  if (filter.groupId !== undefined && entry.groupId !== filter.groupId) return false;
  const at = Date.parse(entry.at);
  if (at < from || at > to) return false;
  const terms = (filter.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const text = `${entry.message}\n${entry.detail ?? ''}`.toLowerCase();
  return terms.every((term) => text.includes(term));
}

export default defineMockHandlers({
  'monitor.logs.sources': ({ serverId }, { mock }) => sourcesOf(watchedOf(mock, serverId).watched),

  'monitor.logs.setSource': ({ serverId, sourceId, enabled }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    const source = [...(watched.read?.sources ?? []), ...watched.addedSources].find((s) => s.id === sourceId);
    if (!source) return notFound('log source', sourceId);
    source.enabled = enabled;
    serverChanged(mock, serverId);
  },

  'monitor.logs.addSource': ({ serverId, path, kind }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    if (UNUSUAL.test(path)) refused('unsafeLogPath', `${path} isn't a log file`);
    const existing = sourcesOf(watched).find((source) => source.origin === 'file' && source.locator === path);
    if (existing) return existing;
    // Read as the login only, never through sudo (MON-7): a file under /var/log needs the adm group.
    const access = accessOf(watched.machine, loginOf(mock, watched));
    const blocked = path.startsWith('/var/log/') && !access.groups.adm && access.privilege !== 'root';
    const source = {
      id: nextId(monitorStore(mock), 'src'),
      kind,
      origin: 'file' as const,
      label: path.slice(path.lastIndexOf('/') + 1) || path,
      locator: path,
      enabled: true,
      root: false,
      available: !blocked,
      reason: blocked ? ('admGroup' as const) : null,
      lastReadAt: null,
      skippedBytes: 0,
      maskedBy: 'shape' as const,
    };
    watched.addedSources.push(source);
    return structuredClone(source);
  },

  'monitor.logs.removeSource': ({ serverId, sourceId }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    const added = watched.addedSources.findIndex((source) => source.id === sourceId);
    if (added >= 0) {
      watched.addedSources.splice(added, 1);
      return;
    }
    if (watched.read?.sources.some((source) => source.id === sourceId))
      refused('notRemovable', 'Only a file you added can be removed; turn this source off instead');
    notFound('log source', sourceId);
  },

  'monitor.logs.search': ({ serverId, filter, cursor, limit }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    const from = filter.from === undefined ? -Infinity : timeOf(filter.from);
    const to = filter.to === undefined ? Infinity : timeOf(filter.to);
    if (from > to) refused('invalidRange', 'The range must start before it ends');
    const found = (watched.read?.entries ?? []).filter((entry) => matches(entry, filter, from, to));
    const { page, nextCursor } = pageOf(found, cursor, Math.min(limit ?? PAGE, MONITOR_LOG_PAGE_MAX));
    return { entries: structuredClone(page), nextCursor };
  },

  'monitor.logs.live': ({ serverId, on }, { mock, origin }) => {
    watchedOf(mock, serverId);
    follow(mock, serverId, origin, on);
  },
});
