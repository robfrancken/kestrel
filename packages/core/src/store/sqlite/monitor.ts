import { suiteError } from '@suite/contracts';

import { checkMonitorPrefs, defaultMonitorPrefs, parseMonitorPrefs } from '../monitor-prefs';
import type { AppStore, MonitorAlertRecord, MonitorServerRecord } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Monitor applet design §4.12 (WP 16.5): the watched Servers and their alerts (034-monitor.sql). Rows cascade with
// their Server; a Server's alerts cascade with its row.

interface ServerRow {
  server_id: string;
  watching: number;
  added_at: string;
  muted_until: string | null;
  prefs_json: string;
}

interface AlertRow {
  id: string;
  server_id: string;
  rule_id: MonitorAlertRecord['ruleId'];
  subject_key: string;
  severity: MonitorAlertRecord['severity'];
  state: MonitorAlertRecord['state'];
  title: string;
  body: string;
  opened_at: string;
  changed_at: string;
  resolved_at: string | null;
  notified_at: string | null;
  snoozed_until: string | null;
  sent_by_watcher: string | null;
  data_json: string;
}

const serverOf = (row: ServerRow): MonitorServerRecord => ({
  serverId: row.server_id,
  watching: row.watching === 1,
  addedAt: row.added_at,
  mutedUntil: row.muted_until,
  prefs: parseMonitorPrefs(fromJson(row.prefs_json)),
});

/** Phase 3's watcher record ({ at, via }); anything else reads as none. */
function sentByWatcher(json: string | null): MonitorAlertRecord['sentByWatcher'] {
  const value = json === null ? null : fromJson(json);
  if (typeof value !== 'object' || value === null) return null;
  const { at, via } = value as Record<string, unknown>;
  return typeof at === 'string' && (via === 'webhook' || via === 'email') ? { at, via } : null;
}

const alertOf = (row: AlertRow): MonitorAlertRecord => ({
  alertId: row.id,
  serverId: row.server_id,
  ruleId: row.rule_id,
  subject: row.subject_key === '' ? null : row.subject_key,
  severity: row.severity,
  state: row.state,
  title: row.title,
  body: row.body,
  openedAt: row.opened_at,
  changedAt: row.changed_at,
  resolvedAt: row.resolved_at,
  snoozedUntil: row.snoozed_until,
  sentByWatcher: sentByWatcher(row.sent_by_watcher),
  notifiedAt: row.notified_at,
  data: fromJson<Record<string, unknown> | null>(row.data_json) ?? {},
});

export function createMonitorServersRepo({ db, open }: RepoContext): AppStore['monitorServers'] {
  const server = db.prepare<[string], { id: string }>('SELECT id FROM servers WHERE id = ?');
  const list = db.prepare<[], ServerRow>('SELECT * FROM monitor_servers ORDER BY added_at, server_id');
  const get = db.prepare<[string], ServerRow>('SELECT * FROM monitor_servers WHERE server_id = ?');
  const insert = db.prepare<[string, string, string]>(
    `INSERT INTO monitor_servers (server_id, watching, added_at, prefs_json) VALUES (?, 1, ?, ?)
     ON CONFLICT (server_id) DO UPDATE SET watching = 1`,
  );
  const setWatching = db.prepare<[string]>('UPDATE monitor_servers SET watching = 0 WHERE server_id = ?');
  const setMuted = db.prepare<[string | null, string]>(
    'UPDATE monitor_servers SET muted_until = ? WHERE server_id = ?',
  );
  const setPrefs = db.prepare<[string, string]>(
    'UPDATE monitor_servers SET prefs_json = ? WHERE server_id = ?',
  );
  const changed = (changes: number, serverId: string): void => {
    if (changes === 0) throw suiteError('NOT_FOUND', `Server ${serverId} isn't watched`);
  };

  return {
    list() {
      open();
      return list.all().map(serverOf);
    },
    get(serverId) {
      open();
      const row = get.get(serverId);
      return row ? serverOf(row) : null;
    },
    watch(serverId, at) {
      open();
      if (!server.get(serverId)) throw suiteError('INTERNAL', `No Server with id ${serverId}`);
      insert.run(serverId, at, toJson(defaultMonitorPrefs()));
      return serverOf(get.get(serverId)!);
    },
    unwatch(serverId) {
      open();
      changed(setWatching.run(serverId).changes, serverId);
    },
    setMuted(serverId, until) {
      open();
      changed(setMuted.run(until, serverId).changes, serverId);
    },
    setPrefs(serverId, prefs) {
      open();
      changed(setPrefs.run(toJson(checkMonitorPrefs(prefs)), serverId).changes, serverId);
      return serverOf(get.get(serverId)!);
    },
  };
}

export function createMonitorAlertsRepo({ db, open, newId }: RepoContext): AppStore['monitorAlerts'] {
  const watched = db.prepare<[string], { server_id: string }>(
    'SELECT server_id FROM monitor_servers WHERE server_id = ?',
  );
  const get = db.prepare<[string], AlertRow>('SELECT * FROM monitor_alerts WHERE id = ?');
  const live = db.prepare<[string, string, string], AlertRow>(
    `SELECT * FROM monitor_alerts WHERE server_id = ? AND rule_id = ? AND subject_key = ? AND state != 'resolved'`,
  );
  const liveFor = db.prepare<[string], AlertRow>(
    `SELECT * FROM monitor_alerts WHERE server_id = ? AND state != 'resolved' ORDER BY opened_at, id`,
  );
  const insert = db.prepare(
    `INSERT INTO monitor_alerts (id, server_id, rule_id, subject_key, severity, state, title, body, opened_at,
       changed_at, data_json)
     VALUES (@id, @serverId, @ruleId, @subjectKey, @severity, 'firing', @title, @body, @openedAt, @openedAt, @data)`,
  );
  const update = db.prepare(
    `UPDATE monitor_alerts SET severity = @severity, state = @state, title = @title, body = @body,
       changed_at = @changedAt, resolved_at = @resolvedAt, notified_at = @notifiedAt, snoozed_until = @snoozedUntil,
       data_json = @data, sent_by_watcher = @sentByWatcher
     WHERE id = @id`,
  );
  const removeFor = db.prepare<[string]>('DELETE FROM monitor_alerts WHERE server_id = ?');
  const prune = db.prepare<[string]>(
    `DELETE FROM monitor_alerts WHERE state = 'resolved' AND resolved_at < ?`,
  );

  return {
    get(alertId) {
      open();
      const row = get.get(alertId);
      return row ? alertOf(row) : null;
    },
    live(serverId, ruleId, subject) {
      open();
      const row = live.get(serverId, ruleId, subject ?? '');
      return row ? alertOf(row) : null;
    },
    open(input) {
      open();
      if (!watched.get(input.serverId))
        throw suiteError('INTERNAL', `Server ${input.serverId} has no monitor row`);
      if (live.get(input.serverId, input.ruleId, input.subject ?? ''))
        throw suiteError('INTERNAL', `A ${input.ruleId} alert is already live for Server ${input.serverId}`);
      const id = newId();
      insert.run({
        id,
        serverId: input.serverId,
        ruleId: input.ruleId,
        subjectKey: input.subject ?? '',
        severity: input.severity,
        title: input.title,
        body: input.body,
        openedAt: input.openedAt,
        data: toJson(input.data),
      });
      return alertOf(get.get(id)!);
    },
    update(alertId, patch) {
      open();
      const row = get.get(alertId);
      if (!row) throw suiteError('NOT_FOUND', `No alert ${alertId}`);
      const next = { ...alertOf(row), ...patch };
      update.run({
        id: alertId,
        severity: next.severity,
        state: next.state,
        title: next.title,
        body: next.body,
        changedAt: patch.changedAt,
        resolvedAt: next.resolvedAt,
        notifiedAt: next.notifiedAt,
        snoozedUntil: next.snoozedUntil,
        data: toJson(next.data),
        sentByWatcher: next.sentByWatcher === null ? null : toJson(next.sentByWatcher),
      });
      return alertOf(get.get(alertId)!);
    },
    list({ serverId, state, limit, before }) {
      open();
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (serverId === undefined)
        where.push('a.server_id IN (SELECT server_id FROM monitor_servers WHERE watching = 1)');
      else {
        where.push('a.server_id = ?');
        params.push(serverId);
      }
      if (state !== undefined) {
        where.push('a.state = ?');
        params.push(state);
      }
      if (before !== undefined) {
        where.push('(a.opened_at < ? OR (a.opened_at = ? AND a.id < ?))');
        params.push(before.openedAt, before.openedAt, before.alertId);
      }
      const rows = db
        .prepare<(string | number)[], AlertRow>(
          `SELECT a.* FROM monitor_alerts a WHERE ${where.join(' AND ')}
           ORDER BY a.opened_at DESC, a.id DESC LIMIT ?`,
        )
        .all(...params, limit + 1);
      return { alerts: rows.slice(0, limit).map(alertOf), more: rows.length > limit };
    },
    liveFor(serverId) {
      open();
      return liveFor.all(serverId).map(alertOf);
    },
    removeForServer(serverId) {
      open();
      return removeFor.run(serverId).changes;
    },
    pruneResolved(before) {
      open();
      return prune.run(before).changes;
    },
  };
}
