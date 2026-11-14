import path from 'node:path';

import { MonitorVulnIdSchema } from '@suite/contracts';
import type Database from 'better-sqlite3';
import { z } from 'zod';

import { openPrivateDatabase } from '#core/store/sqlite/database';
import type { OsvHit } from './osv/client';
import { OsvRecordSchema, type OsvRecord } from './osv/schema';

// The feeds' shared cache (monitor applet design §4.12): <dataDir>/monitor/feeds.db, 0600 in a 0700 folder. What OSV
// matched to each (ecosystem, name, version) key, kept 24 hours; each record with its `modified`, fetched again only
// when OSV says it changed; each feed's last refresh; and offline mode's index of which records name which package.
// No server, Project or path is ever written here: keys are merged across all of them. Everything is bound as a
// parameter. A record is parsed again when it is read, so a file edited by hand is no more trusted than OSV.

export const QUERY_TTL_MS = 24 * 3_600_000;

const HitsSchema = z.array(z.object({ id: MonitorVulnIdSchema, modified: z.string().max(64) })).max(5000);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS osv_queries (key TEXT PRIMARY KEY, hits TEXT NOT NULL, fetched_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS osv_vulns (
  id TEXT PRIMARY KEY,
  modified TEXT NOT NULL,
  record TEXT NOT NULL,
  fetched_at INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS feed_state (
  feed TEXT PRIMARY KEY,
  refreshed_at INTEGER,
  error TEXT
) STRICT;
-- Offline mode: each dump's records by the package they name, and when each dump was read.
CREATE TABLE IF NOT EXISTS osv_offline (
  ecosystem TEXT NOT NULL,
  name TEXT NOT NULL,
  id TEXT NOT NULL,
  PRIMARY KEY (ecosystem, name, id)
) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS osv_dumps (dump TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL) STRICT;
`;

export interface FeedState {
  refreshedAt: number | null;
  error: string | null;
}

export interface FeedsCache {
  /** Cached hits younger than QUERY_TTL_MS, by key; keys not in the map need asking. */
  hits(keys: readonly string[], now: number): Map<string, OsvHit[]>;
  /**
   * Keeps each key's hits. `asked` stamps them asked now; otherwise (keys sent only to cover the others) the answer is
   * kept with the key's old stamp, so a key no target needs any more ages out and stops being sent (security review).
   */
  putHits(entries: readonly [string, OsvHit[]][], now: number, asked?: boolean): void;
  /** Forgets every key of these packages: a package that became private is never sent again (security review). */
  forget(packages: readonly { ecosystem: string; name: string }[]): void;
  /** Every key asked within the TTL's double: what a refresh asks again. */
  knownKeys(now: number): string[];
  /** Cached records by id, with their `modified`. */
  records(ids: readonly string[]): Map<string, OsvRecord>;
  putRecords(records: readonly OsvRecord[], now: number): void;
  feedState(feed: string): FeedState;
  setFeedState(feed: string, state: FeedState): void;
  /** Replaces a dump's index: each record id by the (ecosystem, name) it names. */
  putOfflineIndex(
    dump: string,
    rows: readonly { ecosystem: string; name: string; id: string }[],
    now: number,
  ): void;
  offlineIds(ecosystem: string, name: string): string[];
  dumpFetchedAt(dump: string): number | null;
  /** Every dump indexed, with when it was read. */
  dumps(): { dump: string; fetchedAt: number }[];
  /** Forgets a dump's index (its file is the dumps' own to remove). */
  dropDump(dump: string): void;
  close(): void;
}

export function openFeedsCache(dataDir: string): FeedsCache {
  const db: Database.Database = openPrivateDatabase(path.join(dataDir, 'monitor', 'feeds.db'), (opened) =>
    opened.exec(SCHEMA),
  );
  const getHits = db.prepare<[string, number], { hits: string }>(
    'SELECT hits FROM osv_queries WHERE key = ? AND fetched_at > ?',
  );
  const keepHit = db.prepare<[string, string]>('UPDATE osv_queries SET hits = ? WHERE key = ?');
  const forgetKey = db.prepare<[number, string]>('DELETE FROM osv_queries WHERE substr(key, 1, ?) = ?');
  const putHit = db.prepare<[string, string, number]>(
    'INSERT INTO osv_queries (key, hits, fetched_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET hits = excluded.hits, fetched_at = excluded.fetched_at',
  );
  const getRecord = db.prepare<[string], { record: string }>('SELECT record FROM osv_vulns WHERE id = ?');
  // A dump's records name its ecosystem and that ecosystem's releases (`Ubuntu`, `Ubuntu:24.04:LTS`).
  const clearIndex = db.prepare<[string, string]>(
    "DELETE FROM osv_offline WHERE ecosystem = ? OR ecosystem LIKE ? || ':%'",
  );
  const putRecord = db.prepare<[string, string, string, number]>(
    'INSERT INTO osv_vulns (id, modified, record, fetched_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET modified = excluded.modified, record = excluded.record, fetched_at = excluded.fetched_at',
  );
  const hitsOf = (text: string): OsvHit[] | null => {
    try {
      const parsed = HitsSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  };

  return {
    hits(keys, now) {
      const found = new Map<string, OsvHit[]>();
      for (const key of keys) {
        const row = getHits.get(key, now - QUERY_TTL_MS);
        const hits = row ? hitsOf(row.hits) : null;
        if (hits) found.set(key, hits);
      }
      return found;
    },
    putHits(entries, now, asked = true) {
      db.transaction(() => {
        for (const [key, hits] of entries)
          if (asked) putHit.run(key, JSON.stringify(hits), now);
          else keepHit.run(JSON.stringify(hits), key);
        db.prepare('DELETE FROM osv_queries WHERE fetched_at <= ?').run(now - 2 * QUERY_TTL_MS);
        // A record no cached answer names any more goes too (security review of #834: no retention). A finding keeps
        // its own copy of what it shows, and a later answer that names the record fetches it again.
        db.prepare(
          `DELETE FROM osv_vulns WHERE id NOT IN (
             SELECT json_extract(hit.value, '$.id') FROM osv_queries, json_each(osv_queries.hits) AS hit)`,
        ).run();
      })();
    },
    forget(packages) {
      db.transaction(() => {
        for (const { ecosystem, name } of packages) {
          // packageKey's prefix for every version: `["<ecosystem>","<name>",`.
          const prefix = `${JSON.stringify([ecosystem, name]).slice(0, -1)},`;
          forgetKey.run(prefix.length, prefix);
        }
      })();
    },
    knownKeys(now) {
      return db
        .prepare<[number], { key: string }>('SELECT key FROM osv_queries WHERE fetched_at > ?')
        .all(now - 2 * QUERY_TTL_MS)
        .map((row) => row.key);
    },
    records(ids) {
      const found = new Map<string, OsvRecord>();
      for (const id of ids) {
        const row = getRecord.get(id);
        if (!row) continue;
        try {
          const parsed = OsvRecordSchema.safeParse(JSON.parse(row.record));
          if (parsed.success) found.set(id, parsed.data);
        } catch {
          // An unreadable row is fetched again.
        }
      }
      return found;
    },
    putRecords(records, now) {
      db.transaction(() => {
        for (const record of records) putRecord.run(record.id, record.modified, JSON.stringify(record), now);
      })();
    },
    feedState(feed) {
      const row = db
        .prepare<[string], { refreshed_at: number | null; error: string | null }>(
          'SELECT refreshed_at, error FROM feed_state WHERE feed = ?',
        )
        .get(feed);
      return { refreshedAt: row?.refreshed_at ?? null, error: row?.error ?? null };
    },
    setFeedState(feed, state) {
      db.prepare(
        'INSERT INTO feed_state (feed, refreshed_at, error) VALUES (?, ?, ?) ON CONFLICT (feed) DO UPDATE SET refreshed_at = excluded.refreshed_at, error = excluded.error',
      ).run(feed, state.refreshedAt, state.error);
    },
    putOfflineIndex(dump, rows, now) {
      const insert = db.prepare('INSERT OR IGNORE INTO osv_offline (ecosystem, name, id) VALUES (?, ?, ?)');
      db.transaction(() => {
        clearIndex.run(dump, dump);
        for (const row of rows) insert.run(row.ecosystem, row.name, row.id);
        db.prepare(
          'INSERT INTO osv_dumps (dump, fetched_at) VALUES (?, ?) ON CONFLICT (dump) DO UPDATE SET fetched_at = excluded.fetched_at',
        ).run(dump, now);
      })();
    },
    dumps() {
      return db
        .prepare<[], { dump: string; fetched_at: number }>('SELECT dump, fetched_at FROM osv_dumps')
        .all()
        .map((row) => ({ dump: row.dump, fetchedAt: row.fetched_at }));
    },
    dropDump(dump) {
      db.transaction(() => {
        clearIndex.run(dump, dump);
        db.prepare('DELETE FROM osv_dumps WHERE dump = ?').run(dump);
      })();
    },
    offlineIds(ecosystem, name) {
      return db
        .prepare<[string, string], { id: string }>(
          'SELECT id FROM osv_offline WHERE ecosystem = ? AND name = ?',
        )
        .all(ecosystem, name)
        .map((row) => row.id);
    },
    dumpFetchedAt(dump) {
      return (
        db
          .prepare<[string], { fetched_at: number }>('SELECT fetched_at FROM osv_dumps WHERE dump = ?')
          .get(dump)?.fetched_at ?? null
      );
    },
    close: () => db.close(),
  };
}
