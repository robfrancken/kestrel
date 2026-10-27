import { pendingHandlers } from '#core/server/handlers';

// A step's captures from the review window (review Phase 3 plan §3.1.6, WP 14.15, REVIEW-18). Review Phase 3's PR 8
// implements them.

export default pendingHandlers('14.15', [
  'review.captures.list',
  'review.captures.get',
  'review.captures.remove',
]);
