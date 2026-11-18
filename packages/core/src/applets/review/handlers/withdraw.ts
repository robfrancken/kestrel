import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Withdrawing the QA check after a retarget (review Phase 2 plan §3.2): preview, then post exactly what was previewed.
export default defineHandlers({
  'review.withdraw.preview': ({ sessionId }, { services, signal }) =>
    reviewService(services).withdraw.preview(sessionId, signal),
  'review.withdraw.post': (params, { services, signal }) =>
    reviewService(services).withdraw.post(params, signal),
});
