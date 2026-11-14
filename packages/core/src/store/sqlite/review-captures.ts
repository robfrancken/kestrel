import { suiteError, type BrowserHost, type RepoRef } from '@suite/contracts';

import { captureSummary, type AppStore, type ReviewCaptureRow } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Review Phase 3 plan §3.1.7 (WP 14.15): the review window's captures, oldest first, and the hosts remembered per
// repository (migration 023). A capture's console and network are JSON text, already redacted and capped. §3.6: a
// side-by-side window's captures name their side (migration 035).

interface Row {
  id: string;
  session_id: string;
  step_id: string;
  evidence_id: string | null;
  commit_sha: string;
  url: string;
  console: string;
  network: string;
  console_count: number;
  error_count: number;
  request_count: number;
  failed_count: number;
  dropped_console: number;
  dropped_network: number;
  bytes: number;
  created_at: string;
  side: 'base' | 'branch' | null;
}

const toRow = (row: Row): ReviewCaptureRow => ({
  id: row.id,
  sessionId: row.session_id,
  stepId: row.step_id,
  evidenceId: row.evidence_id,
  sha: row.commit_sha,
  url: row.url,
  console: fromJson(row.console),
  network: fromJson(row.network),
  dropped: { console: row.dropped_console, network: row.dropped_network },
  counts: {
    console: row.console_count,
    errors: row.error_count,
    requests: row.request_count,
    failed: row.failed_count,
  },
  bytes: row.bytes,
  createdAt: row.created_at,
  ...(row.side === null ? {} : { side: row.side }),
});

export function createReviewCapturesRepo({ db, open }: RepoContext): AppStore['reviewCaptures'] {
  const insert = db.prepare(
    `INSERT INTO review_captures (id, session_id, step_id, evidence_id, commit_sha, url, console, network,
       console_count, error_count, request_count, failed_count, dropped_console, dropped_network, bytes, created_at,
       side)
     VALUES (@id, @sessionId, @stepId, @evidenceId, @sha, @url, @console, @network, @consoleCount, @errorCount,
       @requestCount, @failedCount, @droppedConsole, @droppedNetwork, @bytes, @createdAt, @side)`,
  );
  const session = db.prepare<[string], { id: string }>('SELECT id FROM review_sessions WHERE id = ?');
  const list = db.prepare<[string], Row>(
    'SELECT * FROM review_captures WHERE session_id = ? ORDER BY created_at, id',
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_captures WHERE id = ?');
  const remove = db.prepare<[string]>('DELETE FROM review_captures WHERE id = ?');
  const total = db.prepare<[], { bytes: number | null }>('SELECT sum(bytes) AS bytes FROM review_captures');
  const summaries = db.prepare<[string], Omit<Row, 'console' | 'network'>>(
    `SELECT id, session_id, step_id, evidence_id, commit_sha, url, console_count, error_count, request_count,
       failed_count, dropped_console, dropped_network, bytes, created_at, side
     FROM review_captures WHERE session_id = ? ORDER BY created_at, id`,
  );
  const removeClosedBefore = db.prepare<[string]>(
    `DELETE FROM review_captures WHERE session_id IN (SELECT id FROM review_sessions WHERE closed_at < ?)`,
  );

  return {
    insert(row) {
      open();
      if (!session.get(row.sessionId))
        throw suiteError('NOT_FOUND', `Review session ${row.sessionId} not found`);
      if (get.get(row.id)) throw suiteError('INTERNAL', `A capture ${row.id} is stored already`);
      insert.run({
        id: row.id,
        sessionId: row.sessionId,
        stepId: row.stepId,
        evidenceId: row.evidenceId,
        sha: row.sha,
        url: row.url,
        console: toJson(row.console),
        network: toJson(row.network),
        consoleCount: row.counts.console,
        errorCount: row.counts.errors,
        requestCount: row.counts.requests,
        failedCount: row.counts.failed,
        droppedConsole: row.dropped.console,
        droppedNetwork: row.dropped.network,
        bytes: row.bytes,
        createdAt: row.createdAt,
        side: row.side ?? null,
      });
    },
    list(sessionId) {
      open();
      return list.all(sessionId).map(toRow);
    },
    summaries(sessionId) {
      open();
      return summaries
        .all(sessionId)
        .map((row) => captureSummary(toRow({ ...row, console: '[]', network: '[]' })));
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toRow(row) : null;
    },
    remove(id) {
      open();
      remove.run(id);
    },
    totalBytes() {
      open();
      return total.get()?.bytes ?? 0;
    },
    removeClosedBefore(before) {
      open();
      return removeClosedBefore.run(before).changes;
    },
  };
}

/** A repository's key columns: owner and name lowercase, as GitHub compares them. */
const repoKey = (repository: RepoRef) => [
  repository.host.toLowerCase(),
  repository.owner.toLowerCase(),
  repository.name.toLowerCase(),
];

export function createReviewBrowseHostsRepo({ db, open }: RepoContext): AppStore['reviewBrowseHosts'] {
  const list = db.prepare<[string, string, string], BrowserHost>(
    `SELECT host, port FROM review_browse_hosts WHERE repo_host = ? AND owner = ? AND name = ?
     ORDER BY created_at, host, port`,
  );
  const add = db.prepare<[string, string, string, string, number, string]>(
    `INSERT OR IGNORE INTO review_browse_hosts (repo_host, owner, name, host, port, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const remove = db.prepare<[string, string, string, string, number]>(
    'DELETE FROM review_browse_hosts WHERE repo_host = ? AND owner = ? AND name = ? AND host = ? AND port = ?',
  );
  return {
    list(repository) {
      open();
      const [host, owner, name] = repoKey(repository) as [string, string, string];
      return list.all(host, owner, name).map((row) => ({ host: row.host, port: row.port }));
    },
    add(repository, target, at) {
      open();
      const [host, owner, name] = repoKey(repository) as [string, string, string];
      add.run(host, owner, name, target.host, target.port, at);
    },
    remove(repository, target) {
      open();
      const [host, owner, name] = repoKey(repository) as [string, string, string];
      remove.run(host, owner, name, target.host, target.port);
    },
  };
}
