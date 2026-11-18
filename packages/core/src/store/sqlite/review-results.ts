import type { StepResult } from '@suite/contracts';

import type { AppStore, ReviewResultRow } from '../types';
import type { RepoContext } from './context';

// Review design §3.3: a result and a note per step of a session, keyed by the step's id.

interface Row {
  step_id: string;
  result: StepResult | null;
  note: string;
  updated_at: string;
}

const toResult = (row: Row): ReviewResultRow => ({
  stepId: row.step_id,
  result: row.result,
  note: row.note,
  updatedAt: row.updated_at,
});

export function createReviewResultsRepo({ db, open }: RepoContext): AppStore['reviewResults'] {
  const list = db.prepare<[string], Row>(
    'SELECT step_id, result, note, updated_at FROM review_results WHERE session_id = ? ORDER BY step_id',
  );
  // A note left out keeps the stored one (or '' for a new row).
  const set = db.prepare(
    `INSERT INTO review_results (session_id, step_id, result, note, updated_at)
     VALUES (@sessionId, @stepId, @result, coalesce(@note, ''), @at)
     ON CONFLICT (session_id, step_id) DO UPDATE SET result = excluded.result,
       note = coalesce(@note, review_results.note), updated_at = excluded.updated_at`,
  );
  const stepIds = db.prepare<[string], { step_id: string }>(
    'SELECT step_id FROM review_results WHERE session_id = ?',
  );
  const remove = db.prepare<[string, string]>(
    'DELETE FROM review_results WHERE session_id = ? AND step_id = ?',
  );
  const retain = db.transaction((sessionId: string, keep: readonly string[]) => {
    const kept = new Set(keep);
    for (const { step_id } of stepIds.all(sessionId)) if (!kept.has(step_id)) remove.run(sessionId, step_id);
  });

  return {
    list(sessionId) {
      open();
      return list.all(sessionId).map(toResult);
    },
    set(sessionId, stepId, result, note, at) {
      open();
      set.run({ sessionId, stepId, result, note: note ?? null, at });
    },
    retain(sessionId, keep) {
      open();
      retain(sessionId, keep);
    },
  };
}
