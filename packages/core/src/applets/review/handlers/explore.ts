import { pendingHandlers } from '#core/server/handlers';

// Exploratory sessions' timer and wrap-up (review Phase 3 plan §3.2.1, WP 14.17, REVIEW-19). Review Phase 3's PR 9
// implements them.

export default pendingHandlers('14.17', [
  'review.explore.timer',
  'review.explore.preview',
  'review.explore.post',
]);
