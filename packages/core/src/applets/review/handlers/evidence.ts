import { pendingHandlers } from '#core/server/handlers';

// Screenshots per step, kept locally without their metadata (review Phase 2 plan §3.4). They land in WP 14.10
// (Phase 2 PR 5); until then they reject UNSUPPORTED.

export default pendingHandlers('14.10', [
  'review.evidence.add',
  'review.evidence.list',
  'review.evidence.get',
  'review.evidence.remove',
  'review.evidence.export',
]);
