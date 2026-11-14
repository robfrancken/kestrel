import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.7 (2.59.0): end of life. WP 16.12 builds it; until then it rejects UNSUPPORTED.
export default pendingHandlers('16.12', ['monitor.eol.list']);
