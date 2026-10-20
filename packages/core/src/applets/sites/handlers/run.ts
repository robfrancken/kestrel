import { pendingHandlers } from '#core/server/handlers';

// Start, restart and stop (local sites design §5): frozen by WP 13.1, built in WP 13.3.
export default pendingHandlers('13.3', ['sites.start', 'sites.restart', 'sites.stop']);
