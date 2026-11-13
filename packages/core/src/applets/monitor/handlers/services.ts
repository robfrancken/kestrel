import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.13: WP 16.5 implements these; until then they reject UNSUPPORTED.
export default pendingHandlers('16.5', ['monitor.services.list', 'monitor.services.pin']);
