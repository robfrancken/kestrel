import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Warnings before testing and the recommended branch rules (review Phase 2 plan §3.5). It only reads.

export default defineHandlers({
  'review.preflight': (params, { services, signal }) => reviewService(services).preflight(params, signal),
});
