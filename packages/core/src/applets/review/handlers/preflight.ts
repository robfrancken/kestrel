import { pendingHandlers } from '#core/server/handlers';

// Warnings before testing and the recommended branch rules (review Phase 2 plan §3.5). They land in WP 14.11
// (Phase 2 PR 6); until then the method rejects UNSUPPORTED.

export default pendingHandlers('14.11', ['review.preflight']);
