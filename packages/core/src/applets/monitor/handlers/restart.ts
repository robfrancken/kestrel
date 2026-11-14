import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.9, MON-34 (2.61.0): restarting services through {applet.deploy}'s engine. WP 16.19 builds
// it, on WP 16.18's `restart` area; until then it rejects UNSUPPORTED.
export default pendingHandlers('16.19', ['monitor.restart.plan', 'monitor.restart.apply']);
