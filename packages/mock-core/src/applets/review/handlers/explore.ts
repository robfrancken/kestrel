import { defineMockHandlers } from '#mock-core/runtime/define';
import { addNote, listNotes, postWrapUp, previewWrapUp, removeNote, timer, updateNote } from '../explore';

// Exploratory sessions (review Phase 3 plan §3.2.1) in the mock: the timer, notes and the wrap-up.

export default defineMockHandlers({
  'review.explore.timer': ({ sessionId, action }, { mock }) => timer(mock, sessionId, action),
  'review.explore.preview': ({ sessionId, summary }, { mock }) => previewWrapUp(mock, sessionId, summary),
  'review.explore.post': ({ sessionId, previewHash }, { mock }) => postWrapUp(mock, sessionId, previewHash),
  'review.notes.list': ({ sessionId }, { mock }) => listNotes(mock, sessionId),
  'review.notes.add': (params, { mock }) => addNote(mock, params),
  'review.notes.update': (params, { mock }) => updateNote(mock, params),
  'review.notes.remove': ({ noteId }, { mock }) => removeNote(mock, noteId),
});
