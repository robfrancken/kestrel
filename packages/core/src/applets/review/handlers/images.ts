import { pendingHandlers } from '#core/server/handlers';

// Review Phase 3 plan §3.5 (2.74.0): the image CI built from a session's tested commit. UNSUPPORTED until review's
// side (WP 14.19) lands; the mock answers it meanwhile.

export default pendingHandlers('14.19', ['review.images.forSession']);
