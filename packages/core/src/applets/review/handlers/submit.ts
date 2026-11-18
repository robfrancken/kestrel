import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Signing off (review design §3.5): preview, then post exactly what was previewed.
export default defineHandlers({
  'review.submit.preview': (params, { services, signal }) =>
    reviewService(services).submit.preview(params, signal),
  'review.submit.post': (params, { services, signal }) => reviewService(services).submit.post(params, signal),
});
