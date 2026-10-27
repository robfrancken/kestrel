import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Exploratory sessions' timer and wrap-up (review Phase 3 plan §3.2.1, WP 14.17, REVIEW-19). The wrap-up posts one
// comment, exactly as previewed.

export default defineHandlers({
  'review.explore.timer': (params, { services }) => reviewService(services).explore.timer(params),
  'review.explore.preview': (params, { services, signal }) =>
    reviewService(services).explore.preview(params, signal),
  'review.explore.post': (params, { services, signal }) =>
    reviewService(services).explore.post(params, signal),
});
