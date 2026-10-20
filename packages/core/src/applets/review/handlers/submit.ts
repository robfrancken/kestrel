import { pendingHandlers } from '#core/server/handlers';

// Signing off (review design §3.5): frozen by WP 14.1, built in WP 14.3.
export default pendingHandlers('14.3', ['review.submit.preview', 'review.submit.post']);
