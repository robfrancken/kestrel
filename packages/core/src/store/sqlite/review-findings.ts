import { suiteError } from '@suite/contracts';

import type { AppStore, ReviewFindingRow } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// WP 14.14a: findings, oldest first (migration 025). What a finding copied (its requests and its step diff) and the
// tester's words are one JSON bundle; its posts are another.

interface Row {
  id: string;
  session_id: string;
  step_id: string;
  evidence_id: string | null;
  capture_id: string | null;
  commit_sha: string;
  diff_id: string | null;
  bundle: string;
  posted: string;
  bytes: number;
  created_at: string;
}

type Bundle = Omit<
  ReviewFindingRow,
  'id' | 'sessionId' | 'stepId' | 'evidenceId' | 'captureId' | 'sha' | 'posted' | 'bytes' | 'createdAt'
>;

const toRow = (row: Row): ReviewFindingRow => {
  const bundle = fromJson<Bundle>(row.bundle);
  return {
    id: row.id,
    sessionId: row.session_id,
    stepId: row.step_id,
    sha: row.commit_sha,
    title: bundle.title,
    description: bundle.description,
    url: bundle.url,
    evidenceId: row.evidence_id,
    captureId: row.capture_id,
    siteId: bundle.siteId,
    requests: bundle.requests,
    requestsOmitted: bundle.requestsOmitted,
    requestsInvalid: bundle.requestsInvalid,
    diff: bundle.diff,
    diffState: bundle.diffState,
    posted: fromJson(row.posted),
    bytes: row.bytes,
    createdAt: row.created_at,
  };
};

const bundleOf = (row: ReviewFindingRow): Bundle => ({
  title: row.title,
  description: row.description,
  url: row.url,
  siteId: row.siteId,
  requests: row.requests,
  requestsOmitted: row.requestsOmitted,
  requestsInvalid: row.requestsInvalid,
  diff: row.diff,
  diffState: row.diffState,
});

export function createReviewFindingsRepo({ db, open }: RepoContext): AppStore['reviewFindings'] {
  const insert = db.prepare(
    `INSERT INTO review_findings (id, session_id, step_id, evidence_id, capture_id, commit_sha, diff_id, bundle,
       posted, bytes, created_at)
     VALUES (@id, @sessionId, @stepId, @evidenceId, @captureId, @sha, @diffId, @bundle, @posted, @bytes, @createdAt)`,
  );
  const session = db.prepare<[string], { id: string }>('SELECT id FROM review_sessions WHERE id = ?');
  const list = db.prepare<[string], Row>(
    'SELECT * FROM review_findings WHERE session_id = ? ORDER BY created_at, id',
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_findings WHERE id = ?');
  const count = db.prepare<[string], { count: number }>(
    'SELECT count(*) AS count FROM review_findings WHERE session_id = ?',
  );
  const setPosted = db.prepare<[string, string]>('UPDATE review_findings SET posted = ? WHERE id = ?');
  const byDiff = db.prepare<[string], Row>(
    'SELECT * FROM review_findings WHERE diff_id = ? ORDER BY created_at, id LIMIT 1',
  );
  const remove = db.prepare<[string]>('DELETE FROM review_findings WHERE id = ?');
  const total = db.prepare<[], { bytes: number | null }>('SELECT sum(bytes) AS bytes FROM review_findings');
  const removeClosedBefore = db.prepare<[string]>(
    `DELETE FROM review_findings WHERE session_id IN (SELECT id FROM review_sessions WHERE closed_at < ?)`,
  );
  const addPost = db.transaction((id: string, post: ReviewFindingRow['posted'][number]) => {
    const row = get.get(id);
    if (!row) throw suiteError('NOT_FOUND', `Finding ${id} not found`);
    setPosted.run(toJson([...fromJson<ReviewFindingRow['posted']>(row.posted), post]), id);
  });

  return {
    insert(row) {
      open();
      if (!session.get(row.sessionId))
        throw suiteError('NOT_FOUND', `Review session ${row.sessionId} not found`);
      if (get.get(row.id)) throw suiteError('INTERNAL', `A finding ${row.id} is stored already`);
      insert.run({
        id: row.id,
        sessionId: row.sessionId,
        stepId: row.stepId,
        evidenceId: row.evidenceId,
        captureId: row.captureId,
        sha: row.sha,
        diffId: row.diff?.id ?? null,
        bundle: toJson(bundleOf(row)),
        posted: toJson(row.posted),
        bytes: row.bytes,
        createdAt: row.createdAt,
      });
    },
    list(sessionId) {
      open();
      return list.all(sessionId).map(toRow);
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toRow(row) : null;
    },
    count(sessionId) {
      open();
      return count.get(sessionId)?.count ?? 0;
    },
    addPost(id, post) {
      open();
      addPost(id, post);
    },
    remove(id) {
      open();
      remove.run(id);
    },
    diff(diffId) {
      open();
      const row = byDiff.get(diffId);
      return row ? toRow(row).diff : null;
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
