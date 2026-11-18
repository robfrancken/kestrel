import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Review Phase 3 plan §3.5 (2.74.0, WP 14.19): the image CI built from a session's tested commit, read from its
// `preview-image` commit status and offered only when it passes every check. It runs nothing: Run image hands it to
// sites.runImage, whose plan the user reads.

export default defineHandlers({
  'review.images.forSession': ({ sessionId }, { services, signal }) =>
    reviewService(services).images.forSession(sessionId, signal),
});
