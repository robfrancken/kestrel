import { pendingHandlers } from '#core/server/handlers';

// An exploratory session's notes (review Phase 3 plan §3.2.1, WP 14.17, REVIEW-19). Review Phase 3's PR 9 implements
// them.

export default pendingHandlers('14.17', [
  'review.notes.list',
  'review.notes.add',
  'review.notes.update',
  'review.notes.remove',
]);
