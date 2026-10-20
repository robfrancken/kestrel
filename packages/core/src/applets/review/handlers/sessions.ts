import { pendingHandlers } from '#core/server/handlers';

// Test sessions (review design §3.3): frozen by WP 14.1, built in WP 14.3.
export default pendingHandlers('14.3', [
  'review.sessions.list',
  'review.sessions.get',
  'review.sessions.remove',
  'review.sessions.start',
  'review.sessions.update',
  'review.sessions.setStep',
]);
