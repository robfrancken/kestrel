import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.8 (2.59.0): hardening checks and certificates. WP 16.13 builds them; until then they reject
// UNSUPPORTED.
export default pendingHandlers('16.13', ['monitor.hardening.list', 'monitor.certificates.list']);
