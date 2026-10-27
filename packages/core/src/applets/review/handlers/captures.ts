import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// A step's captures from the review window (review Phase 3 plan §3.1.6, WP 14.15, REVIEW-18), kept locally beside its
// screenshots.

export default defineHandlers({
  'review.captures.list': ({ sessionId }, { services }) => reviewService(services).captures.list(sessionId),
  'review.captures.get': ({ captureId }, { services }) => reviewService(services).captures.get(captureId),
  'review.captures.remove': ({ captureId }, { services }) =>
    reviewService(services).captures.remove(captureId),
});
