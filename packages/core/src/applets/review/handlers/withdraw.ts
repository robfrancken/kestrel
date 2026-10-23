import { pendingHandlers } from '#core/server/handlers';

// Withdrawing the QA check after a retarget (review Phase 2 plan §3.2): one previewed failure record. It lands in
// WP 14.9 (Phase 2 PR 3); until then it rejects UNSUPPORTED.

export default pendingHandlers('14.9', ['review.withdraw.preview', 'review.withdraw.post']);
