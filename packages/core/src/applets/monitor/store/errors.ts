import {
  MONITOR_ERROR_HOURS,
  MONITOR_ERROR_TITLE_MAX,
  MONITOR_LOG_DETAIL_BYTES,
  MONITOR_LOG_MESSAGE_BYTES,
  type MonitorErrorGroup,
  type MonitorErrorGroupSummary,
  type MonitorErrorSort,
  type MonitorErrorStatus,
  type MonitorLogKind,
} from '@suite/contracts';
import type Database from 'better-sqlite3';

import { cutUtf8 } from '#core/util/utf8';
import { monitorGroupId } from './ids';

// Monitor applet design §4.5 and MON-12: error groups by fingerprint, each with its own redacted sample and hourly
// counts, kept 90 days after they were last seen. A resolved group seen again is open again and regressed; an ignored
// one keeps counting. Lists page by (sort value, group id), so pages from several Servers merge in one order.

const HOUR_MS = 3_600_000;
const KEEP_MS = 90 * 24 * HOUR_MS;
const CULPRIT_MAX = 1024;

/** One error line, fingerprinted: `key` is 32 hex characters. */
export interface ErrorSighting {
  key: string;
  kind: MonitorLogKind;
  level: number;
  title: string;
  culprit: string | null;
  release: string | null;
  at: number; // epoch milliseconds
  sample: { sourceId: string; message: string; detail: string | null };
}

export interface ErrorsStore {
  recordError(sighting: ErrorSighting): {
    groupId: string;
    isNew: boolean;
    regressed: boolean;
    status: MonitorErrorStatus;
  };
  /** One page in `sort` order, newest or largest first. `before` is the last group of the previous page. */
  errorGroups(
    query: {
      status?: MonitorErrorStatus;
      sort: MonitorErrorSort;
      limit: number;
      before?: { value: number; groupId: string };
    },
    now: number,
  ): { groups: MonitorErrorGroupSummary[]; more: boolean };
  errorGroup(key: string, now: number): MonitorErrorGroup | null;
  /** False for an unknown key. */
  setErrorStatus(key: string, status: MonitorErrorStatus): boolean;
  /** Removes groups unseen for 90 days and hourly counts older than that. */
  sweepErrors(now: number): void;
}

interface GroupRow {
  key: string;
  kind: MonitorLogKind;
  level: number;
  title: string;
  culprit: string | null;
  count: number;
  first_seen: number;
  last_seen: number;
  status: MonitorErrorStatus;
  regressed_at: number | null;
  first_release: string | null;
  last_release: string | null;
  sample_at: number;
  sample_source: string;
  sample_message: string;
  sample_detail: string | null;
}

const SORT_COLUMN: Record<MonitorErrorSort, 'last_seen' | 'count' | 'first_seen'> = {
  lastSeen: 'last_seen',
  count: 'count',
  firstSeen: 'first_seen',
};

const iso = (ms: number): string => new Date(ms).toISOString();
const hourOf = (ms: number): number => Math.floor(ms / HOUR_MS) * 3600;

export function createErrorsStore(db: Database.Database, serverId: string): ErrorsStore {
  const get = db.prepare<[string], GroupRow>('SELECT * FROM error_groups WHERE key = ?');
  const insert = db.prepare(
    `INSERT INTO error_groups (key, kind, level, title, culprit, count, first_seen, last_seen, status, first_release,
       last_release, sample_at, sample_source, sample_message, sample_detail)
     VALUES (@key, @kind, @level, @title, @culprit, 1, @at, @at, 'open', @release, @release, @at, @sourceId, @message,
       @detail)`,
  );
  const seen = db.prepare(
    `UPDATE error_groups SET count = count + 1, level = MAX(level, @level), first_seen = MIN(first_seen, @at),
       last_seen = MAX(last_seen, @at), last_release = COALESCE(@release, last_release),
       status = @status, regressed_at = @regressedAt,
       sample_at = @at, sample_source = @sourceId, sample_message = @message, sample_detail = @detail
     WHERE key = @key`,
  );
  const count = db.prepare<[string, number]>(
    `INSERT INTO error_counts (key, hour, count) VALUES (?, ?, 1)
     ON CONFLICT (key, hour) DO UPDATE SET count = count + 1`,
  );
  const status = db.prepare<[MonitorErrorStatus, string]>('UPDATE error_groups SET status = ? WHERE key = ?');
  const sweepGroups = db.prepare<[number]>(
    'DELETE FROM error_counts WHERE key IN (SELECT key FROM error_groups WHERE last_seen < ?)',
  );
  const sweepGroupRows = db.prepare<[number]>('DELETE FROM error_groups WHERE last_seen < ?');
  const sweepCounts = db.prepare<[number]>('DELETE FROM error_counts WHERE hour < ?');

  /** Each group's counts for the last 24 hours, oldest first. */
  const hourly = (keys: readonly string[], now: number): Map<string, number[]> => {
    const last = hourOf(now);
    const first = last - (MONITOR_ERROR_HOURS - 1) * 3600;
    const result = new Map(keys.map((key) => [key, Array.from({ length: MONITOR_ERROR_HOURS }, () => 0)]));
    if (keys.length === 0) return result;
    const rows = db
      .prepare<(string | number)[], { key: string; hour: number; count: number }>(
        `SELECT key, hour, count FROM error_counts WHERE hour >= ? AND key IN (${keys.map(() => '?').join(', ')})`,
      )
      .all(first, ...keys);
    for (const row of rows) {
      const slot = (row.hour - first) / 3600;
      const counts = result.get(row.key);
      if (counts && slot >= 0 && slot < MONITOR_ERROR_HOURS) counts[slot] = row.count;
    }
    return result;
  };

  const summaryOf = (row: GroupRow, counts: number[]): MonitorErrorGroupSummary => ({
    groupId: monitorGroupId(serverId, row.key),
    serverId,
    kind: row.kind,
    level: row.level,
    title: row.title,
    culprit: row.culprit,
    count: row.count,
    hourly: counts,
    firstSeen: iso(row.first_seen),
    lastSeen: iso(row.last_seen),
    status: row.status,
    regressedAt: row.regressed_at === null ? null : iso(row.regressed_at),
  });

  return {
    recordError(sighting) {
      const sample = {
        key: sighting.key,
        level: Math.min(5, Math.max(0, Math.trunc(sighting.level))),
        at: sighting.at,
        release: sighting.release,
        sourceId: sighting.sample.sourceId,
        message: cutUtf8(sighting.sample.message, MONITOR_LOG_MESSAGE_BYTES),
        detail:
          sighting.sample.detail === null ? null : cutUtf8(sighting.sample.detail, MONITOR_LOG_DETAIL_BYTES),
      };
      const existing = get.get(sighting.key);
      count.run(sighting.key, hourOf(sighting.at));
      if (!existing) {
        insert.run({
          ...sample,
          kind: sighting.kind,
          title: cutUtf8(sighting.title, MONITOR_ERROR_TITLE_MAX) || sighting.kind,
          culprit: sighting.culprit === null ? null : cutUtf8(sighting.culprit, CULPRIT_MAX),
        });
        return {
          groupId: monitorGroupId(serverId, sighting.key),
          isNew: true,
          regressed: false,
          status: 'open',
        };
      }
      const regressed = existing.status === 'resolved';
      const next: MonitorErrorStatus = regressed ? 'open' : existing.status;
      seen.run({ ...sample, status: next, regressedAt: regressed ? sighting.at : existing.regressed_at });
      return { groupId: monitorGroupId(serverId, sighting.key), isNew: false, regressed, status: next };
    },
    errorGroups({ status: wanted, sort, limit, before }, now) {
      const column = SORT_COLUMN[sort];
      const where: string[] = [];
      const params: (string | number)[] = [];
      if (wanted !== undefined) {
        where.push('status = ?');
        params.push(wanted);
      }
      if (before !== undefined) {
        where.push(`(${column} < ? OR (${column} = ? AND key || '.' || ? < ?))`);
        params.push(before.value, before.value, serverId, before.groupId);
      }
      const rows = db
        .prepare<(string | number)[], GroupRow>(
          `SELECT * FROM error_groups ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY ${column} DESC, key DESC LIMIT ?`,
        )
        .all(...params, limit + 1);
      const page = rows.slice(0, limit);
      const counts = hourly(
        page.map((row) => row.key),
        now,
      );
      return {
        groups: page.map((row) => summaryOf(row, counts.get(row.key) ?? [])),
        more: rows.length > limit,
      };
    },
    errorGroup(key, now) {
      const row = get.get(key);
      if (!row) return null;
      return {
        ...summaryOf(row, hourly([key], now).get(key) ?? []),
        firstRelease: row.first_release,
        lastRelease: row.last_release,
        sample: {
          at: iso(row.sample_at),
          sourceId: row.sample_source,
          message: row.sample_message,
          detail: row.sample_detail,
        },
      };
    },
    setErrorStatus(key, next) {
      return status.run(next, key).changes > 0;
    },
    sweepErrors(now) {
      sweepGroups.run(now - KEEP_MS);
      sweepGroupRows.run(now - KEEP_MS);
      sweepCounts.run(hourOf(now - KEEP_MS));
    },
  };
}
