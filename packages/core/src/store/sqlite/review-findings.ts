import { suiteError } from '@suite/contracts';

import { findingSummary, type AppStore, type ReviewFindingRow } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// WP 14.14a: findings, oldest first (migrations 025, 026). The copied requests and the tester's words are one JSON
// bundle; the title, the counts, the step diff and the posts have their own columns, so the list and the diff lookup
// never parse the bundle.

interface Row {
  id: string;
  session_id: string;
  step_id: string;
  evidence_id: string | null;
  capture_id: string | null;
  commit_sha: string;
  diff_id: string | null;
  title: string;
  counts: string;
  diff: string | null;
  bundle: string;
  posted: string;
  bytes: number;
  created_at: string;
}

type Bundle = Omit<
  ReviewFindingRow,
  | 'id'
  | 'sessionId'
  | 'stepId'
  | 'evidenceId'
  | 'captureId'
  | 'sha'
  | 'title'
  | 'counts'
  | 'diff'
  | 'posted'
  | 'bytes'
  | 'createdAt'
>;

type SummaryRow = Omit<Row, 'diff_id' | 'diff' | 'bundle' | 'bytes'>;

const toRow = (row: Row): ReviewFindingRow => {
  const bundle = fromJson<Bundle>(row.bundle);
  return {
    id: row.id,
    sessionId: row.session_id,
    stepId: row.step_id,
    sha: row.commit_sha,
    title: row.title,
    description: bundle.description,
    url: bundle.url,
    evidenceId: row.evidence_id,
    captureId: row.capture_id,
    siteId: bundle.siteId,
    requests: bundle.requests,
    requestsOmitted: bundle.requestsOmitted,
    requestsInvalid: bundle.requestsInvalid,
    diff: row.diff === null ? null : fromJson(row.diff),
    diffState: bundle.diffState,
    posted: fromJson(row.posted),
    counts: fromJson(row.counts),
    bytes: row.bytes,
    createdAt: row.created_at,
  };
};

const bundleOf = (row: ReviewFindingRow): Bundle => ({
  description: row.description,
  url: row.url,
  siteId: row.siteId,
  requests: row.requests,
  requestsOmitted: row.requestsOmitted,
  requestsInvalid: row.requestsInvalid,
  diffState: row.diffState,
});

export function createReviewFindingsRepo({ db, open }: RepoContext): AppStore['reviewFindings'] {
  const insert = db.prepare(
    `INSERT INTO review_findings (id, session_id, step_id, evidence_id, capture_id, commit_sha, diff_id, title,
       counts, diff, bundle, posted, bytes, created_at)
     VALUES (@id, @sessionId, @stepId, @evidenceId, @captureId, @sha, @diffId, @title, @counts, @diff, @bundle,
       @posted, @bytes, @createdAt)`,
  );
  const session = db.prepare<[string], { id: string }>('SELECT id FROM review_sessions WHERE id = ?');
  const summaries = db.prepare<[string], SummaryRow>(
    `SELECT id, session_id, step_id, evidence_id, capture_id, commit_sha, title, counts, posted, created_at
     FROM review_findings WHERE session_id = ? ORDER BY created_at, id`,
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_findings WHERE id = ?');
  const count = db.prepare<[string], { count: number }>(
    'SELECT count(*) AS count FROM review_findings WHERE session_id = ?',
  );
  const setPosted = db.prepare<[string, string]>('UPDATE review_findings SET posted = ? WHERE id = ?');
  const byDiff = db.prepare<[string], { diff: string | null }>(
    'SELECT diff FROM review_findings WHERE diff_id = ? ORDER BY created_at, id LIMIT 1',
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
        title: row.title,
        counts: toJson(row.counts),
        diff: row.diff === null ? null : toJson(row.diff),
        bundle: toJson(bundleOf(row)),
        posted: toJson(row.posted),
        bytes: row.bytes,
        createdAt: row.createdAt,
      });
    },
    summaries(sessionId) {
      open();
      return summaries.all(sessionId).map((row) =>
        findingSummary({
          id: row.id,
          sessionId: row.session_id,
          stepId: row.step_id,
          sha: row.commit_sha,
          title: row.title,
          counts: fromJson(row.counts),
          evidenceId: row.evidence_id,
          captureId: row.capture_id,
          posted: fromJson(row.posted),
          createdAt: row.created_at,
        }),
      );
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
      const diff = byDiff.get(diffId)?.diff;
      return diff ? fromJson(diff) : null;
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
