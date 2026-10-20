import { pendingHandlers } from '#core/server/handlers';

// Pull requests and their base branch's checklists (review design §2.1 items 4 and 6): frozen by WP 14.1, built in
// WP 14.3.
export default pendingHandlers('14.3', ['review.pulls.list', 'review.pulls.get', 'review.checklists.list']);
