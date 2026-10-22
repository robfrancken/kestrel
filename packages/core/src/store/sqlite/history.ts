import { suiteError, type HistoryEntry, type HistoryQuery, type QueryParams } from '@suite/contracts';
import type Database from 'better-sqlite3';

import type { AppStore } from '../types';
import type { RepoContext } from './context';
import { ftsPhrase } from './fts';

interface Row {
  id: string;
  connection_id: string;
  connection_name: string;
  database: string | null;
  sql: string;
  executed_at: string;
  duration_ms: number;
  status: HistoryEntry['status'];
  row_count: number | null;
  rows_affected: number | null;
  error_message: string | null;
  origin: HistoryEntry['origin'];
  /** JSON of the run's parameters (WP 5.13), or null. */
  params: string | null;
}

const toEntry = (row: Row): HistoryEntry => ({
  id: row.id,
  connectionId: row.connection_id,
  connectionName: row.connection_name,
  database: row.database,
  sql: row.sql,
  executedAt: row.executed_at,
  durationMs: row.duration_ms,
  status: row.status,
  rowCount: row.row_count,
  rowsAffected: row.rows_affected,
  errorMessage: row.error_message,
  origin: row.origin,
  ...(row.params === null ? {} : { params: JSON.parse(row.params) as QueryParams }),
});

const COLUMNS =
  'id, connection_id, connection_name, database, sql, executed_at, duration_ms, status, row_count, rows_affected, error_message, origin, params';

/** Row keys per millisecond: seq = executedAt in ms × SLOTS + a counter, so seq order is time order. */
const SLOTS = 1024;

const instant = (timestamp: string): number | null => {
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : null;
};

/** SQLite's LIKE folds ASCII case only, so it serves ASCII needles; others go through suite_contains. */
const isAscii = (text: string): boolean => [...text].every((c) => c.charCodeAt(0) < 128);
const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * Query history (spec 01 §4.6) with an FTS5 trigram index on the SQL text. Results are newest first, because the
 * paging cursor (`before`) is an executedAt (02 §2.9); entries with the same executedAt come newest-added first.
 */
export function createHistoryRepo({ db, now, newId, open }: RepoContext): AppStore['history'] {
  // Text too short for a trigram is matched by scanning, with the same case folding as the memory store.
  db.function('suite_contains', { deterministic: true }, (haystack: unknown, needle: unknown) =>
    String(haystack).toLowerCase().includes(String(needle)) ? 1 : 0,
  );
  const lastInSlot = db.prepare<[number, number], { seq: number | null }>(
    'SELECT max(seq) AS seq FROM query_history WHERE seq >= ? AND seq < ?',
  );
  const taken = db.prepare<[number], { seq: number }>('SELECT seq FROM query_history WHERE seq = ?');
  const insert = db.prepare(
    `INSERT INTO query_history (seq, ${COLUMNS}) VALUES (@seq, @id, @connectionId, @connectionName, @database,
     @sql, @executedAt, @durationMs, @status, @rowCount, @rowsAffected, @errorMessage, @origin, @params)`,
  );
  const removeIds = db.prepare<[string]>(
    'DELETE FROM query_history WHERE id IN (SELECT value FROM json_each(?))',
  );
  const clearAll = db.prepare('DELETE FROM query_history');
  const clearConnection = db.prepare<[string]>('DELETE FROM query_history WHERE connection_id = ?');
  const count = db.prepare<[], { n: number }>('SELECT count(*) AS n FROM query_history');
  const pruneBefore = db.prepare<[number]>('DELETE FROM query_history WHERE seq < ?');
  const pruneBeyond = db.prepare<[number]>(
    'DELETE FROM query_history WHERE seq < (SELECT seq FROM query_history ORDER BY seq DESC LIMIT 1 OFFSET ?)',
  );
  const searches = new Map<string, Database.Statement<unknown[], Row>>();

  const nextSeq = (executedAt: string): number => {
    const ms = instant(executedAt);
    if (ms === null)
      throw suiteError('INVALID_INPUT', `History entry executedAt is not a timestamp: ${executedAt}`);
    const last = lastInSlot.get(ms * SLOTS, (ms + 1) * SLOTS)?.seq ?? null;
    if (last === null) return ms * SLOTS;
    // More than SLOTS entries in one millisecond spill into the following keys: harmless for ordering in practice.
    let seq = last + 1;
    while (taken.get(seq)) seq++;
    return seq;
  };

  const search = (query: HistoryQuery): HistoryEntry[] => {
    const where: string[] = [];
    const params: unknown[] = [];
    let from = 'query_history h';
    let order = 'h.seq';
    const text = query.text ?? '';
    const phrase = ftsPhrase(text);
    if (phrase !== null) {
      // Walk the FTS index newest first (its rowid is seq) and stop at the limit.
      from = 'query_history_fts f JOIN query_history h ON h.seq = f.rowid';
      order = 'f.rowid';
      where.push('query_history_fts MATCH ?');
      params.push(phrase);
    } else if (text !== '' && isAscii(text)) {
      where.push("h.sql LIKE ? ESCAPE '\\'");
      params.push(likePattern(text));
    } else if (text !== '') {
      where.push('suite_contains(h.sql, ?)');
      params.push(text.toLowerCase());
    }
    if (query.connectionId !== undefined) {
      where.push('h.connection_id = ?');
      params.push(query.connectionId);
    }
    if (query.status !== undefined) {
      where.push('h.status = ?');
      params.push(query.status);
    }
    if (query.before !== undefined) {
      const ms = instant(query.before);
      if (ms !== null) {
        where.push(`${order} < ?`);
        params.push(ms * SLOTS);
      }
      where.push('h.executed_at < ?');
      params.push(query.before);
    }
    const sql = `SELECT ${COLUMNS.split(', ')
      .map((c) => `h.${c}`)
      .join(', ')} FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${order} DESC LIMIT ?`;
    let statement = searches.get(sql);
    if (!statement) {
      statement = db.prepare<unknown[], Row>(sql);
      searches.set(sql, statement);
    }
    return statement.all(...params, query.limit).map(toEntry);
  };

  const prune = db.transaction(
    ({ maxEntries, retentionDays }: { maxEntries: number; retentionDays: number }) => {
      let removed = 0;
      if (retentionDays > 0) {
        const cutoff = Date.parse(now()) - retentionDays * 86_400_000;
        removed += pruneBefore.run(cutoff * SLOTS).changes;
      }
      if (maxEntries > 0 && (count.get()?.n ?? 0) > maxEntries) {
        removed += pruneBeyond.run(maxEntries - 1).changes;
      }
      return removed;
    },
  );

  return {
    add(entry) {
      open();
      insert.run({
        ...entry,
        id: newId(),
        seq: nextSeq(entry.executedAt),
        params: entry.params ? JSON.stringify(entry.params) : null,
      });
    },
    search(query) {
      open();
      return search(query);
    },
    delete(ids) {
      open();
      removeIds.run(JSON.stringify(ids));
    },
    clear(connectionId) {
      open();
      if (connectionId === undefined) clearAll.run();
      else clearConnection.run(connectionId);
    },
    prune(policy) {
      open();
      return prune(policy);
    },
  };
}
