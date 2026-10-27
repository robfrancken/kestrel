import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// An exploratory session's notes (review Phase 3 plan §3.2.1, WP 14.17, REVIEW-19).

export default defineHandlers({
  'review.notes.list': ({ sessionId }, { services }) => reviewService(services).notes.list(sessionId),
  'review.notes.add': (params, { services }) => reviewService(services).notes.add(params),
  'review.notes.update': (params, { services }) => reviewService(services).notes.update(params),
  'review.notes.remove': ({ noteId }, { services }) => reviewService(services).notes.remove(noteId),
});
