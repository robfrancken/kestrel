import { defineHandlers, pendingHandlers } from '../server/handlers';

// WP 0.2 stub (spec 02 §6.4). WP 2.8 owns this file and replaces it with the real handlers.
export default defineHandlers(
  pendingHandlers('2.8', [
    'connections.external.detect',
    'connections.external.read',
    'connections.external.import',
  ]),
);
