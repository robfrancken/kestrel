import { defineHandlers } from '#core/server/handlers';
import { reviewService } from '../service';

// Test sessions (review design §3.3), and comparing and updating them to the pull request's head (review Phase 2
// plan §3.1).
export default defineHandlers({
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
  'review.sessions.compare': ({ sessionId }, { services, signal }) =>
    reviewService(services).sessions.compare(sessionId, signal),
  'review.sessions.updateHead': ({ sessionId }, { services, signal }) =>
    reviewService(services).sessions.updateHead(sessionId, signal),
});
