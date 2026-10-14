import { pendingHandlers } from '../server/handlers';

// notifications.* (suite principles §7). Owner: F4 (WP 11.4); these reject with UNSUPPORTED until then.
export default pendingHandlers('11.4', ['notifications.list', 'notifications.markRead']);
