import { NOTES_PER_SESSION_MAX, suiteError, type NoteKind, type ReviewNote } from '@suite/contracts';

import type { ReviewNoteRow } from '#core/store/types';
import type { ReviewDeps } from './deps';
import { elapsedAt, exploring } from './explore';
import type { Sessions } from './sessions';

// Review Phase 3 plan §3.2.1 (PR 9, REVIEW-19): the notes a tester takes during an exploratory session, each with the
// timer's time when it was taken, and at most NOTES_PER_SESSION_MAX of them. A note may point at one of the session's
// own screenshots. They are posted only in the wrap-up, as plain text (markdown.ts, review focus 7).

export interface Notes {
  /** Oldest first. */
  list(sessionId: string): ReviewNote[];
  add(params: {
    sessionId: string;
    kind: NoteKind;
    text: string;
    evidenceId?: string | undefined;
  }): ReviewNote;
  update(params: { noteId: string; kind?: NoteKind | undefined; text?: string | undefined }): ReviewNote;
  remove(noteId: string): void;
}

export function createNotes(
  deps: Pick<ReviewDeps, 'store' | 'now' | 'newId'>,
  sessions: Pick<Sessions, 'live' | 'changed'>,
): Notes {
  const { store } = deps;

  /** The note, on a live exploratory session; NOT_FOUND for an unknown id. */
  const find = (noteId: string): { note: ReviewNoteRow; row: ReturnType<typeof exploring> } => {
    const note = store.reviewNotes.get(noteId);
    if (!note) throw suiteError('NOT_FOUND', `Note ${noteId} not found`);
    return { note, row: exploring(sessions, note.sessionId) };
  };

  return {
    list: (sessionId) => store.reviewNotes.list(exploring(sessions, sessionId).id),

    add({ sessionId, kind, text, evidenceId }) {
      const row = exploring(sessions, sessionId);
      if (store.reviewNotes.list(row.id).length >= NOTES_PER_SESSION_MAX)
        throw suiteError('INVALID_INPUT', `A session keeps at most ${NOTES_PER_SESSION_MAX} notes`, {
          data: { reason: 'tooMany' },
        });
      // Only a screenshot of this session: another session's is no note's to point at.
      if (evidenceId !== undefined && store.reviewEvidence.get(evidenceId)?.sessionId !== row.id)
        throw suiteError('NOT_FOUND', 'That screenshot was not found');
      const now = deps.now();
      const note: ReviewNoteRow = {
        id: deps.newId(),
        sessionId: row.id,
        kind,
        text,
        evidenceId: evidenceId ?? null,
        at: now.toISOString(),
        elapsedMs: elapsedAt(row.explore, now),
      };
      store.reviewNotes.insert(note);
      sessions.changed(row, {}, 'updated');
      return note;
    },

    update({ noteId, kind, text }) {
      const { note, row } = find(noteId);
      const next = { ...note, kind: kind ?? note.kind, text: text ?? note.text };
      store.reviewNotes.update(next);
      sessions.changed(row, {}, 'updated');
      return next;
    },

    remove(noteId) {
      const { row } = find(noteId);
      store.reviewNotes.remove(noteId);
      sessions.changed(row, {}, 'updated');
    },
  };
}
