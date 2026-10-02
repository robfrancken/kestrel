import { defineHandlers, pendingHandlers } from '../server/handlers';

// WP 0.2 stub (spec 02 §6.4). WP 1.7 owns this file and replaces it with the real handlers.
export default defineHandlers(pendingHandlers('1.7', ['history.search', 'history.delete', 'history.clear']));
