import { pendingHandlers } from '#core/server/handlers';

// Server observability (2.63.0): site checks from the server, which WP 16.22 builds; until then monitor.sites.list
// rejects UNSUPPORTED, and nothing reaches a server.
export default pendingHandlers('16.22', ['monitor.sites.list']);
