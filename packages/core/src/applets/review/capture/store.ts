import { CAPTURE_LIMITS, suiteError, type ReviewCapture, type ReviewCaptureSummary } from '@suite/contracts';

import type { ReviewCaptureRow } from '#core/store/types';
import type { ReviewDeps } from '../deps';
import type { Sessions } from '../sessions';

// Review Phase 3 plan §3.1.6 (PR 8, REVIEW-18): a step's captures from the review window, kept locally beside its
// screenshots and never uploaded (RV6). The review window's service adds them (browser/service.ts); they move with
// their session on Update and Start over, go with it, and follow the screenshots' retention (evidence/retention.ts).

export interface Captures {
  /** Oldest first, without their entries. NOT_FOUND for an unknown session. */
  list(sessionId: string): ReviewCaptureSummary[];
  get(captureId: string): ReviewCapture;
  remove(captureId: string): void;
}

const toCapture = (row: ReviewCaptureRow): ReviewCapture => ({
  id: row.id,
  sessionId: row.sessionId,
  stepId: row.stepId,
  evidenceId: row.evidenceId,
  sha: row.sha,
  url: row.url,
  console: row.console,
  network: row.network,
  dropped: row.dropped,
  createdAt: row.createdAt,
});

export function createCaptures(
  deps: Pick<ReviewDeps, 'store'>,
  sessions: Pick<Sessions, 'changed'>,
): Captures {
  const { store } = deps;
  const find = (captureId: string): ReviewCaptureRow => {
    const row = store.reviewCaptures.get(captureId);
    if (!row) throw suiteError('NOT_FOUND', 'That capture was not found');
    return row;
  };

  return {
    list(sessionId) {
      if (!store.reviewSessions.get(sessionId))
        throw suiteError('NOT_FOUND', `Session ${sessionId} not found`);
      return store.reviewCaptures.summaries(sessionId).slice(0, CAPTURE_LIMITS.perSession);
    },
    get: (captureId) => toCapture(find(captureId)),
    remove(captureId) {
      const row = find(captureId);
      store.reviewCaptures.remove(row.id);
      const session = store.reviewSessions.get(row.sessionId);
      if (session) sessions.changed(session, {}, 'updated');
    },
  };
}
