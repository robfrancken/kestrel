import { suiteError, type ReviewSubmission, type SuiteError, type Verdict } from '@suite/contracts';

import type { AppStore, ReviewPostedText, ReviewSubmissionRow } from '../types';
import { fromJson, toJson, type RepoContext } from './context';

// Review design §3.3 and §3.5: each sign-off of a session, oldest first (seq), with each part's id and URL once it is
// posted and the exact text it posts, so Retry the rest posts the same text after a restart. record_kind is what the
// sign-off posts on the commit ('none' for Comment only signed in with a token); record_id stays null until it is.

interface Row {
  id: string;
  session_id: string;
  verdict: Verdict;
  sha: string;
  review_id: string | null;
  review_url: string | null;
  record_kind: 'checkRun' | 'status' | 'none';
  record_id: string | null;
  record_url: string | null;
  comment_id: string | null;
  comment_url: string | null;
  external_id: string | null;
  external_url: string | null;
  unapproved: 0 | 1 | null;
  state: 'posted' | 'partial';
  error: string | null;
  posted: string;
  summary: string;
  login: string;
  at: string;
}

const toRow = (row: Row): ReviewSubmissionRow => ({
  submission: {
    id: row.id,
    sessionId: row.session_id,
    verdict: row.verdict,
    sha: row.sha,
    state: row.state,
    review: row.review_id === null ? null : { id: row.review_id, url: row.review_url ?? '' },
    record:
      row.record_id === null || row.record_kind === 'none'
        ? null
        : { kind: row.record_kind, id: row.record_id, url: row.record_url },
    comment: row.comment_id === null ? null : { id: row.comment_id, url: row.comment_url ?? '' },
    error: row.error === null ? null : fromJson<SuiteError>(row.error),
    at: row.at,
    // Review Phase 3 plan §3.3.5 (migration 021): GitLab's external status check, and the approval withdrawn.
    external: row.external_id === null ? null : { id: row.external_id, url: row.external_url },
    unapproved: row.unapproved === null ? null : row.unapproved === 1,
  },
  posted: fromJson<ReviewPostedText>(row.posted),
  summary: row.summary,
  login: row.login,
});

/** The columns that change as parts are posted. */
const parts = (submission: ReviewSubmission) => ({
  id: submission.id,
  reviewId: submission.review?.id ?? null,
  reviewUrl: submission.review?.url ?? null,
  recordId: submission.record?.id ?? null,
  recordUrl: submission.record?.url ?? null,
  commentId: submission.comment?.id ?? null,
  commentUrl: submission.comment?.url ?? null,
  externalId: submission.external?.id ?? null,
  externalUrl: submission.external?.url ?? null,
  unapproved: submission.unapproved === null ? null : submission.unapproved ? 1 : 0,
  state: submission.state,
  error: submission.error === null ? null : toJson(submission.error),
});

export function createReviewSubmissionsRepo({ db, open }: RepoContext): AppStore['reviewSubmissions'] {
  const list = db.prepare<[string], Row>(
    'SELECT * FROM review_submissions WHERE session_id = ? ORDER BY seq',
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_submissions WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO review_submissions (id, session_id, verdict, sha, review_id, review_url, record_kind, record_id,
       record_url, comment_id, comment_url, external_id, external_url, unapproved, state, error, posted, summary,
       login, at)
     VALUES (@id, @sessionId, @verdict, @sha, @reviewId, @reviewUrl, @recordKind, @recordId, @recordUrl, @commentId,
       @commentUrl, @externalId, @externalUrl, @unapproved, @state, @error, @posted, @summary, @login, @at)`,
  );
  const update = db.prepare(
    `UPDATE review_submissions SET review_id = @reviewId, review_url = @reviewUrl, record_id = @recordId,
       record_url = @recordUrl, comment_id = @commentId, comment_url = @commentUrl, external_id = @externalId,
       external_url = @externalUrl, unapproved = @unapproved, state = @state, error = @error
     WHERE id = @id`,
  );

  return {
    list(sessionId) {
      open();
      return list.all(sessionId).map(toRow);
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toRow(row) : null;
    },
    insert({ submission, posted, summary, login }) {
      open();
      insert.run({
        ...parts(submission),
        sessionId: submission.sessionId,
        verdict: submission.verdict,
        sha: submission.sha,
        recordKind: posted.record.kind,
        posted: toJson(posted),
        summary,
        login,
        at: submission.at,
      });
    },
    update(submission) {
      open();
      if (update.run(parts(submission)).changes === 0)
        throw suiteError('NOT_FOUND', `No review submission with id ${submission.id}`);
    },
  };
}
