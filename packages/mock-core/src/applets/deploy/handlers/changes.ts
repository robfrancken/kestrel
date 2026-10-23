import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyChange, discardChange, planChange } from '../changes';

// Change sets (deploy Phase 2 plan §3.1): planned and registered as the approval's preview, applied by their hash.

export default defineMockHandlers({
  'deploy.changes.plan': (params, { mock }) => planChange(mock, params),
  'deploy.changes.apply': (params, { mock, origin, signal }) => applyChange(mock, params, origin, signal),
  'deploy.changes.discard': ({ changeSetId }, { mock }) => discardChange(mock, changeSetId),
});
