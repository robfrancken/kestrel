import { toSuiteError, type NoteKind, type ReviewNote } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef, watch } from 'vue';

import { useReviewStore } from './review';
import { useSessionStore } from './session';

// The open exploratory session's notes, timer and wrap-up (review Phase 3 plan §3.2.1, PR 11, REVIEW-19). The core
// keeps the timer and the notes, so two windows agree; the wrap-up posts one comment, only after its preview and the
// tester's Post, bound to the preview's hash (PREVIEW_REQUIRED when anything changed since, as a sign-off).

export interface WrapUpPreview {
  previewHash: string;
  mode: 'create' | 'update';
  body: string;
}

export const useExploreStore = defineStore('review.explore', () => {
  const review = useReviewStore();
  const sessions = useSessionStore();
  const core = () => review.context().core;

  /** The open session's notes, oldest first. */
  const notes = shallowRef<ReviewNote[]>([]);
  const preview = shallowRef<WrapUpPreview | null>(null);
  const posted = shallowRef<{ url: string } | null>(null);
  const posting = shallowRef(false);
  let loads = 0;
  let previews = 0;

  async function load(): Promise<void> {
    const session = sessions.session;
    const mine = ++loads;
    if (!session?.explore) {
      notes.value = [];
      return;
    }
    try {
      const listed = await core().review.notes.list({ sessionId: session.id });
      if (mine === loads) notes.value = listed;
    } catch (error) {
      if (mine === loads) review.fail('review.explore.error.notes', error);
    }
  }

  watch(
    () => sessions.session?.id ?? null,
    () => {
      preview.value = null;
      posted.value = null;
      void load();
    },
    { immediate: true },
  );

  /** Start, pause or resume: the core answers with the timer's state, which the session then carries. */
  async function timer(action: 'start' | 'pause' | 'resume'): Promise<void> {
    const session = sessions.session;
    if (!session?.explore) return;
    try {
      const explore = await core().review.explore.timer({ sessionId: session.id, action });
      if (sessions.session?.id === session.id) sessions.session = { ...sessions.session, explore };
    } catch (error) {
      review.fail('review.explore.error.timer', error);
    }
  }

  async function addNote(kind: NoteKind, text: string): Promise<boolean> {
    const session = sessions.session;
    if (!session?.explore) return false;
    try {
      const note = await core().review.notes.add({ sessionId: session.id, kind, text });
      loads++;
      notes.value = [...notes.value, note];
      return true;
    } catch (error) {
      review.fail('review.explore.error.add', error);
      return false;
    }
  }

  async function setKind(note: ReviewNote, kind: NoteKind): Promise<void> {
    if (note.kind === kind) return;
    try {
      const updated = await core().review.notes.update({ noteId: note.id, kind });
      notes.value = notes.value.map((kept) => (kept.id === updated.id ? updated : kept));
    } catch (error) {
      review.fail('review.explore.error.update', error);
    }
  }

  async function removeNote(note: ReviewNote): Promise<void> {
    try {
      await core().review.notes.remove({ noteId: note.id });
      notes.value = notes.value.filter((kept) => kept.id !== note.id);
    } catch (error) {
      review.fail('review.explore.error.remove', error);
    }
  }

  /** The comment the wrap-up would post with `summary`, exactly; the latest call wins. */
  async function previewWrapUp(summary: string): Promise<void> {
    const session = sessions.session;
    if (!session?.explore) return;
    const mine = ++previews;
    try {
      const found = await core().review.explore.preview({ sessionId: session.id, summary });
      if (mine === previews)
        preview.value = {
          previewHash: found.previewHash,
          mode: found.comment.mode,
          body: found.comment.body,
        };
    } catch (error) {
      if (mine === previews) {
        preview.value = null;
        review.fail('review.explore.error.preview', error);
      }
    }
  }

  /** Posts the previewed comment; a preview that no longer matches is taken again, and nothing is posted. */
  async function post(summary: string): Promise<void> {
    const session = sessions.session;
    const shown = preview.value;
    if (!session || !shown || posting.value) return;
    posting.value = true;
    try {
      const { comment } = await core().review.explore.post({
        sessionId: session.id,
        previewHash: shown.previewHash,
      });
      posted.value = { url: comment.url };
      await sessions.reload().catch(() => undefined);
    } catch (error) {
      if (toSuiteError(error).code === 'PREVIEW_REQUIRED') {
        const c = review.context();
        c.toasts.show({ kind: 'info', title: c.i18n.t('review.explore.changed') });
        await previewWrapUp(summary);
      } else review.fail('review.explore.error.post', error);
    } finally {
      posting.value = false;
    }
  }

  return { notes, preview, posted, posting, load, timer, addNote, setKind, removeNote, previewWrapUp, post };
});
