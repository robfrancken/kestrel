import { suiteError, type NoteKind } from '@suite/contracts';

import type { AppStore, ReviewNoteRow } from '../types';
import type { RepoContext } from './context';

// Review Phase 3 plan §3.2.1 (migration 024): an exploratory session's notes. A note goes with its session (ON DELETE
// CASCADE), moves with it when the session is superseded (review-sessions.ts), and loses its screenshot when that is
// removed (ON DELETE SET NULL).

interface Row {
  id: string;
  session_id: string;
  kind: NoteKind;
  text: string;
  evidence_id: string | null;
  at: string;
  elapsed_ms: number;
}

const toNote = (row: Row): ReviewNoteRow => ({
  id: row.id,
  sessionId: row.session_id,
  kind: row.kind,
  text: row.text,
  evidenceId: row.evidence_id,
  at: row.at,
  elapsedMs: row.elapsed_ms,
});

export function createReviewNotesRepo({ db, open }: RepoContext): AppStore['reviewNotes'] {
  const sessionExists = db.prepare<[string], { found: number }>(
    'SELECT 1 AS found FROM review_sessions WHERE id = ?',
  );
  const get = db.prepare<[string], Row>('SELECT * FROM review_notes WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO review_notes (id, session_id, kind, text, evidence_id, at, elapsed_ms)
     VALUES (@id, @sessionId, @kind, @text, @evidenceId, @at, @elapsedMs)`,
  );
  const list = db.prepare<[string], Row>('SELECT * FROM review_notes WHERE session_id = ? ORDER BY at, id');
  const update = db.prepare<[NoteKind, string, string]>(
    'UPDATE review_notes SET kind = ?, text = ? WHERE id = ?',
  );
  const remove = db.prepare<[string]>('DELETE FROM review_notes WHERE id = ?');

  return {
    insert(row) {
      open();
      if (!sessionExists.get(row.sessionId))
        throw suiteError('NOT_FOUND', `No review session with id ${row.sessionId}`);
      if (get.get(row.id)) throw suiteError('INTERNAL', `A note ${row.id} is stored already`);
      insert.run({ ...row });
    },
    list(sessionId) {
      open();
      return list.all(sessionId).map(toNote);
    },
    get(id) {
      open();
      const row = get.get(id);
      return row ? toNote(row) : null;
    },
    update(row) {
      open();
      if (update.run(row.kind, row.text, row.id).changes === 0)
        throw suiteError('NOT_FOUND', `No note with id ${row.id}`);
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}
