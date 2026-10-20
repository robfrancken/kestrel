import { pendingHandlers } from '../server/handlers';

// activity.* (WP 4.1): frozen for WP 5.10, which replaces these stubs.
export default pendingHandlers('5.10', [
  'activity.list',
  'activity.locks',
  'activity.kill',
  'activity.status',
  'activity.variables',
]);
