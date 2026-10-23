import { defineMockHandlers } from '#mock-core/runtime/define';
import { approvalFor } from '../approvals';

// Whether a commit was signed off (review Phase 2 plan §3.7), from the mock's GitHub records.

export default defineMockHandlers({
  'review.approvals.forCommit': (query, { mock }) => approvalFor(mock, query),
});
