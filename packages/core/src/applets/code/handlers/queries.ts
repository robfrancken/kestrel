import { pendingHandlers } from '#core/server/handlers';

// code.queries.inline (query-lens design §4.3). Owner: C6b (WP 8.6b); rejects with UNSUPPORTED until then.
export default pendingHandlers('8.6b', ['code.queries.inline']);
