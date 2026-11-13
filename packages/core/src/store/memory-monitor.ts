import { suiteError } from '@suite/contracts';

import { checkMonitorPrefs, defaultMonitorPrefs } from './monitor-prefs';
import type { AppStore, MonitorAlertRecord, MonitorServerRecord } from './types';

// The in-memory store's monitor tables (monitor applet design §4.12), as 034-monitor.sql shapes them: rows cascade
// with their Server (`removeServer`), and a Server's alerts with its row.

export interface MemoryMonitorDeps {
  open: () => void;
  newId: () => string;
  hasServer: (id: string) => boolean;
}

export interface MemoryMonitor {
  monitorServers: AppStore['monitorServers'];
  monitorAlerts: AppStore['monitorAlerts'];
  /** As ON DELETE CASCADE does when its Server goes. */
  removeServer(serverId: string): void;
}

const copy = <T>(value: T): T => structuredClone(value);
const newestFirst = (a: MonitorAlertRecord, b: MonitorAlertRecord): number =>
  a.openedAt === b.openedAt ? (a.alertId < b.alertId ? 1 : -1) : a.openedAt < b.openedAt ? 1 : -1;

export function createMemoryMonitor({ open, newId, hasServer }: MemoryMonitorDeps): MemoryMonitor {
  const servers = new Map<string, MonitorServerRecord>();
  const alerts = new Map<string, MonitorAlertRecord>();
  const row = (serverId: string): MonitorServerRecord => {
    const found = servers.get(serverId);
    if (!found) throw suiteError('NOT_FOUND', `Server ${serverId} isn't watched`);
    return found;
  };
  const isLive = (alert: MonitorAlertRecord): boolean => alert.state !== 'resolved';
  const findLive = (
    serverId: string,
    ruleId: string,
    subject: string | null,
  ): MonitorAlertRecord | undefined =>
    [...alerts.values()].find(
      (a) => isLive(a) && a.serverId === serverId && a.ruleId === ruleId && a.subject === subject,
    );
  const removeAlerts = (keep: (alert: MonitorAlertRecord) => boolean): number => {
    let removed = 0;
    for (const [id, alert] of alerts)
      if (!keep(alert)) {
        alerts.delete(id);
        removed += 1;
      }
    return removed;
  };

  const monitorServers: AppStore['monitorServers'] = {
    list() {
      open();
      return [...servers.values()]
        .sort((a, b) =>
          a.addedAt === b.addedAt ? (a.serverId < b.serverId ? -1 : 1) : a.addedAt < b.addedAt ? -1 : 1,
        )
        .map(copy);
    },
    get(serverId) {
      open();
      const found = servers.get(serverId);
      return found ? copy(found) : null;
    },
    watch(serverId, at) {
      open();
      if (!hasServer(serverId)) throw suiteError('INTERNAL', `No Server with id ${serverId}`);
      const found = servers.get(serverId);
      const next = found
        ? { ...found, watching: true }
        : { serverId, watching: true, addedAt: at, mutedUntil: null, prefs: defaultMonitorPrefs() };
      servers.set(serverId, next);
      return copy(next);
    },
    unwatch(serverId) {
      open();
      row(serverId).watching = false;
    },
    setMuted(serverId, until) {
      open();
      row(serverId).mutedUntil = until;
    },
    setPrefs(serverId, prefs) {
      open();
      const found = row(serverId);
      found.prefs = copy(checkMonitorPrefs(prefs));
      return copy(found);
    },
  };

  const monitorAlerts: AppStore['monitorAlerts'] = {
    get(alertId) {
      open();
      const found = alerts.get(alertId);
      return found ? copy(found) : null;
    },
    live(serverId, ruleId, subject) {
      open();
      const found = findLive(serverId, ruleId, subject);
      return found ? copy(found) : null;
    },
    open(input) {
      open();
      if (!servers.has(input.serverId))
        throw suiteError('INTERNAL', `Server ${input.serverId} has no monitor row`);
      if (findLive(input.serverId, input.ruleId, input.subject))
        throw suiteError('INTERNAL', `A ${input.ruleId} alert is already live for Server ${input.serverId}`);
      const alert: MonitorAlertRecord = {
        alertId: newId(),
        serverId: input.serverId,
        ruleId: input.ruleId,
        subject: input.subject,
        severity: input.severity,
        state: 'firing',
        title: input.title,
        body: input.body,
        openedAt: input.openedAt,
        changedAt: input.openedAt,
        resolvedAt: null,
        snoozedUntil: null,
        sentByWatcher: null,
        notifiedAt: null,
        data: copy(input.data),
      };
      alerts.set(alert.alertId, alert);
      return copy(alert);
    },
    update(alertId, patch) {
      open();
      const found = alerts.get(alertId);
      if (!found) throw suiteError('NOT_FOUND', `No alert ${alertId}`);
      const next = { ...found, ...copy(patch) };
      alerts.set(alertId, next);
      return copy(next);
    },
    list({ serverId, state, limit, before }) {
      open();
      const rows = [...alerts.values()]
        .filter((a) =>
          serverId === undefined ? servers.get(a.serverId)?.watching === true : a.serverId === serverId,
        )
        .filter((a) => state === undefined || a.state === state)
        .filter(
          (a) =>
            before === undefined ||
            a.openedAt < before.openedAt ||
            (a.openedAt === before.openedAt && a.alertId < before.alertId),
        )
        .sort(newestFirst);
      return { alerts: rows.slice(0, limit).map(copy), more: rows.length > limit };
    },
    liveFor(serverId) {
      open();
      return [...alerts.values()]
        .filter((a) => isLive(a) && a.serverId === serverId)
        .sort((a, b) => -newestFirst(a, b))
        .map(copy);
    },
    removeForServer(serverId) {
      open();
      return removeAlerts((a) => a.serverId !== serverId);
    },
    pruneResolved(before) {
      open();
      return removeAlerts((a) => a.state !== 'resolved' || a.resolvedAt === null || a.resolvedAt >= before);
    },
  };

  return {
    monitorServers,
    monitorAlerts,
    removeServer(serverId) {
      servers.delete(serverId);
      removeAlerts((a) => a.serverId !== serverId);
    },
  };
}
