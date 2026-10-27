import { defineHandlers } from '#core/server/handlers';
import { reviewFindings } from '../findings';

// Findings with server-side evidence (capture and snapshot design §8.3, §14, §16.3; WP 14.14a, 2.35.0): filed from a
// step, kept with their own copy of its evidence, and posted as a comment or an issue after a preview.

export default defineHandlers({
  'review.findings.create': (params, { services, origin, signal }) =>
    reviewFindings(services).create(params, origin, signal),
  'review.findings.list': ({ sessionId }, { services }) => reviewFindings(services).list(sessionId),
  'review.findings.get': ({ findingId }, { services }) => reviewFindings(services).get(findingId),
  'review.findings.remove': ({ findingId }, { services }) => reviewFindings(services).remove(findingId),
  'review.findings.preview': ({ findingId, as }, { services, signal }) =>
    reviewFindings(services).preview(findingId, as, signal),
  'review.findings.post': ({ findingId, previewHash }, { services, signal }) =>
    reviewFindings(services).post(findingId, previewHash, signal),
  'review.findings.tracking': ({ sessionId }, { services, origin, signal }) =>
    reviewFindings(services).tracking(sessionId, origin, signal),
  'review.findings.track': ({ sessionId, on }, { services, origin, signal }) =>
    reviewFindings(services).track(sessionId, on, origin, signal),
  'review.findings.stepStarted': ({ sessionId, stepId }, { services, origin, signal }) =>
    reviewFindings(services).stepStarted(sessionId, stepId, origin, signal),
});
