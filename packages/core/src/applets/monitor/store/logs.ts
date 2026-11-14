import {
  MONITOR_LOG_DETAIL_BYTES,
  MONITOR_LOG_MESSAGE_BYTES,
  type MonitorLogEntry,
  type MonitorLogFilter,
  type MonitorLogLevel,
  type MonitorLogSource,
} from '@suite/contracts';
import type Database from 'better-sqlite3';

import { ftsPhrase } from '#core/store/sqlite/fts';
import { cutUtf8 } from '#core/util/utf8';
import { monitorGroupId, monitorGroupKey, timeMs } from './ids';
import { getMeta, setMeta } from './meta';

// Monitor applet design §4.4, §4.12 and MON-8 to MON-11: log sources with where reading reached, and the stored lines.
// Lines are redacted before they get here; the store caps them again. Search text reaches FTS5 as one quoted phrase,
// never as query syntax. Retention removes the oldest lines in batches, so no sweep holds the core for long (MON-19).

/** A source as stored: whether it is turned on lives in the Server's prefs, its cursor is the reader's own JSON. */
export interface StoredLogSource extends Omit<MonitorLogSource, 'enabled'> {
  cursor: unknown;
}

export type DiscoveredLogSource = Omit<StoredLogSource, 'cursor' | 'lastReadAt' | 'skippedBytes'>;

export interface NewLogEntry {
  at: number; // epoch milliseconds
  approx: boolean;
  sourceId: string;
  level: MonitorLogLevel;
  message: string;
  detail: string | null;
  groupKey: string | null;
  release: string | null;
}

export interface LogsStore {
  /** Every source, in id order. */
  sources(): StoredLogSource[];
  /** Discovery's sources: new ones added, known ones updated keeping their cursor, the rest removed but `keep`. */
  syncSources(found: readonly DiscoveredLogSource[], keep: readonly string[]): void;
  /** Adds or updates one source (a file the user added), keeping its cursor. */
  putSource(source: DiscoveredLogSource): void;
  removeSource(id: string): void;
  /** Where reading reached; `skipped` adds to the bytes skipped past the budget. */
  setCursor(id: string, cursor: unknown, at: number, skipped: number): void;
  /** Stores lines; returns them as the contract shapes them, with their ids. */
  appendEntries(entries: readonly NewLogEntry[]): MonitorLogEntry[];
  /** Newest first. `before` is the last entry of the previous page. */
  search(
    filter: MonitorLogFilter,
    limit: number,
    before?: { at: number; id: number },
  ): { entries: MonitorLogEntry[]; more: boolean };
  /** Removes up to `batch` lines older than `olderThan` or past `maxBytes`; true when more are due. */
  sweepLogs(olderThan: number, maxBytes: number, batch: number): boolean;
  /** The stored lines' size in bytes. */
  logBytes(): number;
  /**
   * Error lines (level 4 and up) in the 5 minutes before `now`, the median 5-minute count of the 24 hours, and the
   * 24 hours' total.
   */
  errorRate(now: number): { last5: number; median5: number; day: number };
}

interface EntryRow {
  id: number;
  at: number;
  approx: number;
  source_id: string;
  level: MonitorLogLevel;
  group_key: string | null;
  release: string | null;
  message: string;
  detail: string | null;
}

interface SourceRow {
  id: string;
  kind: MonitorLogSource['kind'];
  origin: MonitorLogSource['origin'];
  label: string;
  locator: string;
  root: number;
  available: number;
  reason: MonitorLogSource['reason'];
  masked_by: MonitorLogSource['maskedBy'];
  cursor_json: string | null;
  last_read_at: number | null;
  skipped_bytes: number;
}

const BYTES_KEY = 'log.bytes';
const FIVE_MINUTES_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const bytesOf = (message: string, detail: string | null): number =>
  Buffer.byteLength(message) + (detail === null ? 0 : Buffer.byteLength(detail));

/** A stored cursor, or null (read again from the source's start rule) when it isn't JSON. */
function parseCursor(json: string | null): unknown {
  if (json === null) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

const sourceOf = (row: SourceRow): StoredLogSource => ({
  id: row.id,
  kind: row.kind,
  origin: row.origin,
  label: row.label,
  locator: row.locator,
  root: row.root === 1,
  available: row.available === 1,
  reason: row.reason,
  maskedBy: row.masked_by,
  cursor: parseCursor(row.cursor_json),
  lastReadAt: row.last_read_at === null ? null : new Date(row.last_read_at).toISOString(),
  skippedBytes: row.skipped_bytes,
});

export function createLogsStore(db: Database.Database, serverId: string): LogsStore {
  const entryOf = (row: EntryRow): MonitorLogEntry => ({
    id: String(row.id),
    at: new Date(row.at).toISOString(),
    approx: row.approx === 1,
    sourceId: row.source_id,
    level: row.level,
    message: row.message,
    detail: row.detail,
    groupId: row.group_key === null ? null : monitorGroupId(serverId, row.group_key),
    release: row.release,
  });
  const sources = db.prepare<[], SourceRow>('SELECT * FROM log_sources ORDER BY id');
  const put = db.prepare(
    `INSERT INTO log_sources (id, kind, origin, label, locator, root, available, reason, masked_by)
     VALUES (@id, @kind, @origin, @label, @locator, @root, @available, @reason, @maskedBy)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, origin = excluded.origin, label = excluded.label,
       locator = excluded.locator, root = excluded.root, available = excluded.available, reason = excluded.reason,
       masked_by = excluded.masked_by`,
  );
  const remove = db.prepare<[string]>('DELETE FROM log_sources WHERE id = ?');
  const cursor = db.prepare<[string | null, number, number, string]>(
    `UPDATE log_sources SET cursor_json = ?, last_read_at = ?, skipped_bytes = skipped_bytes + ? WHERE id = ?`,
  );
  const insert = db.prepare<
    [number, number, string, number, string | null, string | null, string, string | null, number]
  >(
    `INSERT INTO log_entries (at, approx, source_id, level, group_key, release, message, detail, bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const oldestBatch = db.prepare<[number], { id: number; bytes: number; at: number }>(
    'SELECT id, bytes, at FROM log_entries ORDER BY at, id LIMIT ?',
  );
  const removeEntry = db.prepare<[number]>('DELETE FROM log_entries WHERE id = ?');
  const errorBuckets = db.prepare<[number, number, number, number], { bucket: number; n: number }>(
    `SELECT CAST((at - ?) / ? AS INTEGER) AS bucket, COUNT(*) AS n FROM log_entries
     WHERE level >= 4 AND at >= ? AND at < ? GROUP BY bucket`,
  );

  const logBytes = (): number => Number(getMeta(db, BYTES_KEY) ?? 0);
  const putSource = (source: DiscoveredLogSource): void => {
    put.run({ ...source, root: source.root ? 1 : 0, available: source.available ? 1 : 0 });
  };

  return {
    sources: () => sources.all().map(sourceOf),
    syncSources(found, keep) {
      const ids = new Set([...found.map((s) => s.id), ...keep]);
      for (const source of found) putSource(source);
      for (const { id } of sources.all()) if (!ids.has(id)) remove.run(id);
    },
    putSource,
    removeSource: (id) => void remove.run(id),
    setCursor(id, value, at, skipped) {
      cursor.run(value === null || value === undefined ? null : JSON.stringify(value), at, skipped, id);
    },
    appendEntries(entries) {
      let added = 0;
      const stored = entries.map((entry) => {
        const message = cutUtf8(entry.message, MONITOR_LOG_MESSAGE_BYTES);
        const detail = entry.detail === null ? null : cutUtf8(entry.detail, MONITOR_LOG_DETAIL_BYTES);
        const bytes = bytesOf(message, detail);
        added += bytes;
        const { lastInsertRowid } = insert.run(
          entry.at,
          entry.approx ? 1 : 0,
          entry.sourceId,
          entry.level,
          entry.groupKey,
          entry.release,
          message,
          detail,
          bytes,
        );
        return entryOf({
          id: Number(lastInsertRowid),
          at: entry.at,
          approx: entry.approx ? 1 : 0,
          source_id: entry.sourceId,
          level: entry.level,
          group_key: entry.groupKey,
          release: entry.release,
          message,
          detail,
        });
      });
      setMeta(db, BYTES_KEY, String(logBytes() + added));
      return stored;
    },
    search(filter, limit, before) {
      const where: string[] = [];
      const params: (string | number)[] = [];
      const phrase = ftsPhrase(filter.text ?? '');
      if (phrase !== null) {
        where.push('e.id IN (SELECT rowid FROM log_entries_fts WHERE log_entries_fts MATCH ?)');
        params.push(phrase);
      } else if ((filter.text ?? '') !== '') {
        // Under the trigram's three characters: a plain substring scan, the text bound as a parameter.
        where.push("(instr(lower(e.message), ?) > 0 OR instr(lower(coalesce(e.detail, '')), ?) > 0)");
        const text = (filter.text ?? '').toLowerCase();
        params.push(text, text);
      }
      if (filter.sourceIds !== undefined) {
        if (filter.sourceIds.length === 0) return { entries: [], more: false };
        where.push(`e.source_id IN (${filter.sourceIds.map(() => '?').join(', ')})`);
        params.push(...filter.sourceIds);
      }
      if (filter.minLevel !== undefined) {
        where.push('e.level >= ?');
        params.push(filter.minLevel);
      }
      if (filter.from !== undefined) {
        where.push('e.at >= ?');
        params.push(timeMs(filter.from));
      }
      if (filter.to !== undefined) {
        where.push('e.at < ?');
        params.push(timeMs(filter.to));
      }
      if (filter.groupId !== undefined) {
        const key = monitorGroupKey(serverId, filter.groupId);
        if (key === null) return { entries: [], more: false };
        where.push('e.group_key = ?');
        params.push(key);
      }
      if (before !== undefined) {
        where.push('(e.at < ? OR (e.at = ? AND e.id < ?))');
        params.push(before.at, before.at, before.id);
      }
      const rows = db
        .prepare<(string | number)[], EntryRow>(
          `SELECT e.id, e.at, e.approx, e.source_id, e.level, e.group_key, e.release, e.message, e.detail
           FROM log_entries e ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
           ORDER BY e.at DESC, e.id DESC LIMIT ?`,
        )
        .all(...params, limit + 1);
      return { entries: rows.slice(0, limit).map(entryOf), more: rows.length > limit };
    },
    sweepLogs(olderThan, maxBytes, batch) {
      // One transaction: the byte total moves with the rows it counts, even if the app stops halfway (security
      // review: a total left too high would have later sweeps delete lines under the cap).
      return db.transaction(() => {
        let total = logBytes();
        let removed = 0;
        for (const row of oldestBatch.all(batch)) {
          if (row.at >= olderThan && total <= maxBytes) break;
          removeEntry.run(row.id);
          total -= row.bytes;
          removed += 1;
        }
        setMeta(db, BYTES_KEY, String(Math.max(0, total)));
        return removed === batch;
      })();
    },
    logBytes,
    errorRate(now) {
      const from = now - DAY_MS;
      const counts = Array.from({ length: DAY_MS / FIVE_MINUTES_MS }, () => 0);
      for (const { bucket, n } of errorBuckets.all(from, FIVE_MINUTES_MS, from, now)) {
        if (bucket >= 0 && bucket < counts.length) counts[bucket] = n;
      }
      const sorted = [...counts].sort((a, b) => a - b);
      const middle = sorted.length / 2;
      return {
        last5: counts.at(-1) ?? 0,
        median5: ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2,
        day: counts.reduce((sum, n) => sum + n, 0),
      };
    },
  };
}
