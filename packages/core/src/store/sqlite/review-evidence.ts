import { suiteError, type EvidenceMime } from '@suite/contracts';

import type { AppStore, ReviewEvidenceRow } from '../types';
import type { RepoContext } from './context';

// Review Phase 2 plan §3.4: each session's screenshots (migration 017). A row goes with its session (ON DELETE
// CASCADE) and moves with it when the session is superseded (review-sessions.ts); its file is the evidence service's
// (PR 5), which sweeps the files no row names (`orphans`).

interface Row {
  id: string;
  session_id: string;
  step_id: string;
  mime: EvidenceMime;
  bytes: number;
  width: number;
  height: number;
  commit_sha: string;
  sha256: string;
  created_at: string;
}

const toEvidence = (row: Row): ReviewEvidenceRow => ({
  id: row.id,
  sessionId: row.session_id,
  stepId: row.step_id,
  mime: row.mime,
  bytes: row.bytes,
  width: row.width,
  height: row.height,
  sha: row.commit_sha,
  sha256: row.sha256,
  createdAt: row.created_at,
});

const OLDEST_FIRST = 'ORDER BY created_at, id';

export function createReviewEvidenceRepo({ db, open }: RepoContext): AppStore['reviewEvidence'] {
  const sessionExists = db.prepare<[string], { found: number }>(
    'SELECT 1 AS found FROM review_sessions WHERE id = ?',
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_evidence WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO review_evidence (id, session_id, step_id, mime, bytes, width, height, commit_sha, sha256, created_at)
     VALUES (@id, @sessionId, @stepId, @mime, @bytes, @width, @height, @sha, @sha256, @createdAt)`,
  );
  const list = db.prepare<[string], Row>(
    `SELECT * FROM review_evidence WHERE session_id = ? ${OLDEST_FIRST}`,
  );
  const remove = db.prepare<[string]>('DELETE FROM review_evidence WHERE id = ?');
  const total = db.prepare<[], { total: number }>(
    'SELECT COALESCE(SUM(bytes), 0) AS total FROM review_evidence',
  );
  const olderThan = db.prepare<[string], Row>(
    `SELECT e.* FROM review_evidence e JOIN review_sessions s ON s.id = e.session_id
     WHERE s.closed_at < ? ORDER BY e.created_at, e.id`,
  );
  const insertOne = db.transaction((row: ReviewEvidenceRow) => {
    if (!sessionExists.get(row.sessionId))
      throw suiteError('NOT_FOUND', `No review session with id ${row.sessionId}`);
    if (get.get(row.id)) throw suiteError('INTERNAL', `Evidence ${row.id} is stored already`);
    insert.run({ ...row });
  });

  return {
    insert(row) {
      open();
      insertOne(row);
    },
    list(sessionId) {
      open();
      return list.all(sessionId).map(toEvidence);
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toEvidence(row) : null;
    },
    remove(id) {
      open();
      remove.run(id);
    },
    totalBytes() {
      open();
      return total.get()?.total ?? 0;
    },
    olderThan(before) {
      open();
      return olderThan.all(before).map(toEvidence);
    },
    orphans(ids) {
      open();
      return ids.filter((id) => !get.get(id));
    },
  };
}
