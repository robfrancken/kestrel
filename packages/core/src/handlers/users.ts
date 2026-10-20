import { pendingHandlers } from '../server/handlers';

// users.* (WP 4.1): frozen for WP 5.11, which replaces these stubs.
export default pendingHandlers('5.11', ['users.list', 'users.privileges', 'users.preview', 'users.apply']);
