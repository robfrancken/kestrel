import { defineMockHandlers } from '#mock-core/runtime/define';
import {
  createFinding,
  findingTracking,
  getFinding,
  listFindings,
  postFinding,
  previewFinding,
  removeFinding,
  stepStarted,
  trackFindings,
} from '../findings';

// Findings with server-side evidence (WP 14.14a, 2.35.0) in the mock: filed from a step, previewed and posted.

export default defineMockHandlers({
  'review.findings.create': (params, { mock }) => createFinding(mock, params),
  'review.findings.list': ({ sessionId }, { mock }) => listFindings(mock, sessionId),
  'review.findings.get': ({ findingId }, { mock }) => getFinding(mock, findingId),
  'review.findings.remove': ({ findingId }, { mock }) => removeFinding(mock, findingId),
  'review.findings.preview': ({ findingId, as }, { mock }) => previewFinding(mock, findingId, as),
  'review.findings.post': ({ findingId, previewHash }, { mock }) => postFinding(mock, findingId, previewHash),
  'review.findings.tracking': ({ sessionId }, { mock }) => findingTracking(mock, sessionId),
  'review.findings.track': ({ sessionId, on }, { mock }) => trackFindings(mock, sessionId, on),
  'review.findings.stepStarted': ({ sessionId, stepId }, { mock, origin }) =>
    stepStarted(mock, sessionId, stepId, origin),
});
