import { pendingHandlers } from '#core/server/handlers';

// Sharing (local sites Phase 3 plan §3.4, SITES-18): one running site on the LAN or through a tunnel, with an expiry
// and a share key. WP 13.18 implements them.

export default pendingHandlers('13.18', [
  'sites.shares.tools',
  'sites.shares.start',
  'sites.shares.link',
  'sites.shares.stop',
  'sites.shares.setToken',
]);
