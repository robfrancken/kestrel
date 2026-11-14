import { pendingHandlers } from '#core/server/handlers';

// Image sites (2.73.0; review Phase 3 plan §3.5): a pull request's image, by digest, as an untrusted site. UNSUPPORTED
// until their core work (WP 13.24) lands; the mock answers them meanwhile.

export default pendingHandlers('13.24', ['sites.images.plan', 'sites.images.apply', 'sites.images.cancel']);
