import { pendingHandlers } from '#core/server/handlers';

// Parity with the server (local sites design §4.6 workflow 12, Phase 3 plan §3.5, SITES-21): key names and PHP only.
// WP 13.21 implements it.

export default pendingHandlers('13.21', ['sites.parity']);
