import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Test sessions (review design §3.3). Comparing and updating to the head (review Phase 2 plan §3.1) land in WP 14.9
// (Phase 2 PR 3); until then they reject UNSUPPORTED.
export default defineHandlers({
  ...pendingHandlers('14.9', ['review.sessions.compare', 'review.sessions.updateHead']),
  'review.sessions.list': (filter, { services }) => reviewService(services).sessions.list(filter),
  'review.sessions.get': ({ sessionId }, { services, signal }) =>
    reviewService(services).sessions.get(sessionId, signal),
  'review.sessions.remove': ({ sessionId }, { services }) =>
    reviewService(services).sessions.remove(sessionId),
  'review.sessions.start': (params, { services, signal }) =>
    reviewService(services).sessions.start(params, signal),
  'review.sessions.update': ({ sessionId, patch }, { services }) =>
    reviewService(services).sessions.update(sessionId, patch),
  'review.sessions.setStep': (params, { services }) => reviewService(services).sessions.setStep(params),
});
