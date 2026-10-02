import { defineHandlers, pendingHandlers } from '../server/handlers';

// WP 0.2 stub (spec 02 §6.4). WP 1.6 owns this file and replaces it with the real handlers.
export default defineHandlers(
  pendingHandlers('1.6', ['connections.test', 'connections.open', 'connections.close', 'connections.state']),
);
