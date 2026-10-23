import { pendingHandlers } from '#core/server/handlers';

// Whether a commit was signed off, as the release gate sees it (review Phase 2 plan §3.7). It lands with the
// registry in WP 14.12 (Phase 2 PR 7); until then it rejects UNSUPPORTED.

export default pendingHandlers('14.12', ['review.approvals.forCommit']);
