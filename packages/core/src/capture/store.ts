import path from 'node:path';

import type { CapturedRequest, CapturedRequestSummary, CORE_METHODS, ParamsOf } from '@suite/contracts';
import type Database from 'better-sqlite3';

import { openPrivateDatabase } from '#core/store/sqlite/database';
import { fitParts, hasErrors, joinRequest, summaryOf } from './join';
import type { AppPart, HttpPart } from './redact';

// Capture and snapshot design §5.3: one SQLite file per site, `<dataDir>/capture/sites/<siteId>/capture.db` (WAL, the
// folder 0700, the files 0600), so capture's writes stay off the app store. A request is one row: its redacted HTTP
// part and app part as JSON, joined when read, and the columns the list filters on. Its `meta` table keeps the site's
// capture mode, its root and the records the router dropped since the last clear.

type ListParams = Omit<ParamsOf<typeof CORE_METHODS, 'capture.requests.list'>, 'siteId'>;

interface Row {
  request_id: string;
  started_at: number;
  http: string | null;
  app: string | null;
}

export interface CaptureStore {
  /** Writes each part in one transaction, joining it with what the row already has. */
  write(entries: readonly { requestId: string; http?: HttpPart; app?: AppPart }[]): void;
  list(params: ListParams, slowMs: number): { items: CapturedRequestSummary[]; next: string | null };
  get(requestId: string, slowMs: number): CapturedRequest | null;
  clear(): void;
  /** Deletes records started before `before` (epoch ms), then the oldest past `maxRecords` and `maxBytes`. */
  sweep(limits: { before: number; maxRecords: number; maxBytes: number }): number;
  /** The bytes its records hold. */
  bytes(): number;
  /** The oldest record's start (epoch ms), or null. */
  oldest(): number | null;
  /** Deletes its `count` oldest records. */
  dropOldest(count: number): void;
  dropped(): number;
  addDropped(count: number): void;
  meta(key: 'mode' | 'root'): string | null;
  setMeta(key: 'mode' | 'root', value: string): void;
  /** SQLite's auto_vacuum mode for the file. */
  autoVacuum(): 'none' | 'full' | 'incremental';
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS requests (
  request_id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  http TEXT,
  app TEXT,
  bytes INTEGER NOT NULL,
  status INTEGER,
  asset INTEGER NOT NULL,
  errors INTEGER NOT NULL,
  search TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS requests_started ON requests (started_at, request_id);
CREATE INDEX IF NOT EXISTS requests_id ON requests (request_id);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const DEFAULT_LIMIT = 100;
/** `<started_at>:<request_id>` of the last item of a page. */
const CURSOR = /^(\d{1,16}):([ra]_[0-9a-f]{32})$/;

const parsed = <T>(json: string | null): T | null => (json === null ? null : (JSON.parse(json) as T));

export function openCaptureStore(dir: string, siteId: string): CaptureStore {
  const db: Database.Database = openPrivateDatabase(path.join(dir, 'capture.db'), (opened) => {
    // Deleted records' pages go back to the file system after each sweep. The setting takes only on a file with no
    // tables yet, or after a VACUUM (once, for a file an earlier version made).
    opened.pragma('auto_vacuum = INCREMENTAL');
    if (opened.pragma('auto_vacuum', { simple: true }) !== 2) opened.exec('VACUUM');
    opened.exec(SCHEMA);
  });

  const getRow = db.prepare<[string], Row>(
    'SELECT request_id, started_at, http, app FROM requests WHERE request_id = ?',
  );
  const putRow = db.prepare(
    `INSERT OR REPLACE INTO requests (request_id, started_at, http, app, bytes, status, asset, errors, search)
     VALUES (@id, @startedAt, @http, @app, @bytes, @status, @asset, @errors, @search)`,
  );
  const metaOf = db.prepare<[string], { value: string }>('SELECT value FROM meta WHERE key = ?');
  const putMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
  const joined = (row: Row, slowMs: number): CapturedRequest =>
    joinRequest(siteId, row.request_id, parsed<HttpPart>(row.http), parsed<AppPart>(row.app), slowMs);

  const write = db.transaction(
    (entries: readonly { requestId: string; http?: HttpPart; app?: AppPart }[]) => {
      for (const { requestId, http, app } of entries) {
        const row = getRow.get(requestId);
        // One stored record stays under 2 MiB (§5.2), whichever part came first.
        const { http: httpPart, app: appPart } = fitParts(
          http ?? parsed<HttpPart>(row?.http ?? null),
          app ?? parsed<AppPart>(row?.app ?? null),
        );
        const request = joinRequest(siteId, requestId, httpPart, appPart, Infinity);
        const httpJson = httpPart === null ? null : JSON.stringify(httpPart);
        const appJson = appPart === null ? null : JSON.stringify(appPart);
        putRow.run({
          id: requestId,
          startedAt: Date.parse(request.startedAt),
          http: httpJson,
          app: appJson,
          bytes: Buffer.byteLength(httpJson ?? '') + Buffer.byteLength(appJson ?? ''),
          status: request.status,
          asset: request.asset ? 1 : 0,
          errors: hasErrors(appPart) ? 1 : 0,
          search:
            `${request.method} ${request.path} ${appPart?.route?.name ?? ''} ${appPart?.route?.uri ?? ''}`.toLowerCase(),
        });
      }
    },
  );

  function list(
    params: ListParams,
    slowMs: number,
  ): { items: CapturedRequestSummary[]; next: string | null } {
    const where: string[] = [];
    const values: (string | number)[] = [];
    const filter = params.filter ?? {};
    if (filter.hideAssets !== false) where.push('asset = 0');
    if (filter.status === 'error') where.push('status >= 400');
    if (filter.status === 'ok') where.push('status < 400');
    if (filter.hasErrors === true) where.push('errors = 1');
    if (filter.text !== undefined && filter.text !== '') {
      where.push('instr(search, ?) > 0');
      values.push(filter.text.toLowerCase());
    }
    if (params.since !== undefined) {
      where.push('started_at >= ?');
      values.push(Date.parse(params.since));
    }
    if (params.until !== undefined) {
      where.push('started_at <= ?');
      values.push(Date.parse(params.until));
    }
    if (params.cursor !== undefined) {
      const cursor = CURSOR.exec(params.cursor);
      if (cursor === null) return { items: [], next: null };
      where.push('(started_at < ? OR (started_at = ? AND request_id < ?))');
      values.push(Number(cursor[1]), Number(cursor[1]), cursor[2]!);
    }
    const limit = params.limit ?? DEFAULT_LIMIT;
    const rows = db
      .prepare<(string | number)[], Row>(
        `SELECT request_id, started_at, http, app FROM requests ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY started_at DESC, request_id DESC LIMIT ?`,
      )
      .all(...values, limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => summaryOf(joined(row, slowMs))),
      next: rows.length > limit && last !== undefined ? `${last.started_at}:${last.request_id}` : null,
    };
  }

  const count = () => db.prepare<[], { n: number }>('SELECT count(*) AS n FROM requests').get()!.n;
  const bytes = () =>
    db.prepare<[], { n: number | null }>('SELECT sum(bytes) AS n FROM requests').get()!.n ?? 0;
  const dropOldest = (n: number) =>
    db
      .prepare(
        'DELETE FROM requests WHERE request_id IN (SELECT request_id FROM requests ORDER BY started_at, request_id LIMIT ?)',
      )
      .run(n).changes;
  const dropped = () => Number(metaOf.get('dropped')?.value ?? 0);

  return {
    write: (entries) => write(entries),
    list,
    get(requestId, slowMs) {
      const row = getRow.get(requestId);
      return row === undefined ? null : joined(row, slowMs);
    },
    clear() {
      db.prepare('DELETE FROM requests').run();
      putMeta.run('dropped', '0');
    },
    sweep({ before, maxRecords, maxBytes }) {
      let deleted = db.prepare('DELETE FROM requests WHERE started_at < ?').run(before).changes;
      const over = count() - maxRecords;
      if (over > 0) deleted += dropOldest(over);
      // A batch at a time: records differ in size.
      while (bytes() > maxBytes && count() > 0) deleted += dropOldest(Math.max(1, Math.ceil(count() / 20)));
      if (deleted > 0) db.pragma('incremental_vacuum');
      return deleted;
    },
    bytes,
    oldest: () =>
      db.prepare<[], { n: number | null }>('SELECT min(started_at) AS n FROM requests').get()!.n ?? null,
    dropOldest: (n) => void dropOldest(n),
    dropped,
    addDropped: (n) => void putMeta.run('dropped', String(dropped() + n)),
    meta: (key) => metaOf.get(key)?.value ?? null,
    setMeta: (key, value) => void putMeta.run(key, value),
    autoVacuum: () =>
      (['none', 'full', 'incremental'] as const)[db.pragma('auto_vacuum', { simple: true }) as number] ??
      'none',
    close: () => db.close(),
  };
}
