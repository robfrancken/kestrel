import { defineMockHandlers } from '#mock-core/runtime/define';
import { suggestSteps } from '../suggest';

// Review Phase 3 plan §3.2.4 (2.71.0): steps suggested by AI, in the mock.

export default defineMockHandlers({
  'review.steps.suggest': ({ sessionId }, { mock, origin }) => suggestSteps(mock, sessionId, origin),
});
