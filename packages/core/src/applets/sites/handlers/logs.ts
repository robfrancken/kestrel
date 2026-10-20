import { pendingHandlers } from '#core/server/handlers';

// Process logs (local sites design §5.2): frozen by WP 13.1, built in WP 13.3.
export default pendingHandlers('13.3', [
  'sites.logs.read',
  'sites.logs.follow',
  'sites.logs.unfollow',
  'sites.logs.clear',
]);
