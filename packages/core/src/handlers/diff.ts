import { pendingHandlers } from '../server/handlers';

// diff.* (WP 4.1): frozen for WP 5.12, which replaces these stubs.
export default pendingHandlers('5.12', ['diff.compare', 'diff.script', 'diff.apply']);
