import { pendingHandlers } from '#core/server/handlers';

// Change sets (deploy Phase 2 plan §3.1): planned, approved by their hash and applied by a job on the Server. The engine
// lands in WP 15.11b (Phase 2 PR 9); until then they reject UNSUPPORTED.

export default pendingHandlers('15.11b', [
  'deploy.changes.plan',
  'deploy.changes.apply',
  'deploy.changes.discard',
]);
