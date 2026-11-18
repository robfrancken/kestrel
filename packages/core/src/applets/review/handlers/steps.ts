import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Review Phase 3 plan §3.2.4 (WP 5.16): what asking AI for steps would send, kept for the asking window, which then
// sends it with ai.complete.

export default defineHandlers({
  'review.steps.suggest': ({ sessionId }, { services, origin, signal }) =>
    reviewService(services).steps.suggest(sessionId, origin, signal),
});
