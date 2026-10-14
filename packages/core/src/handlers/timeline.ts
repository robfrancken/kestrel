import { pendingHandlers } from '../server/handlers';

// timeline.* (suite principles §6). Owner: F4 (WP 11.4); these reject with UNSUPPORTED until then.
export default pendingHandlers('11.4', ['timeline.list', 'timeline.export']);
