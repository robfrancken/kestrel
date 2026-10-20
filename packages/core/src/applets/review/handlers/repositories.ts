import { pendingHandlers } from '#core/server/handlers';

// Choosing a repository (review design §2.1 item 3): frozen by WP 14.1, built in WP 14.3.
export default pendingHandlers('14.3', ['review.repositories.resolve', 'review.repositories.list']);
