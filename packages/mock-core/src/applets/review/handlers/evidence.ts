import { defineMockHandlers } from '#mock-core/runtime/define';
import { addEvidence, exportEvidence, getEvidence, listEvidence, removeEvidence } from '../evidence';

// Screenshots per step (review Phase 2 plan §3.4), kept in the mock's memory.

export default defineMockHandlers({
  'review.evidence.add': (params, { mock }) => addEvidence(mock, params),
  'review.evidence.list': ({ sessionId }, { mock }) => listEvidence(mock, sessionId),
  'review.evidence.get': ({ evidenceId }, { mock }) => getEvidence(mock, evidenceId),
  'review.evidence.remove': ({ evidenceId }, { mock }) => removeEvidence(mock, evidenceId),
  'review.evidence.export': (params, { mock }) => exportEvidence(mock, params),
});
