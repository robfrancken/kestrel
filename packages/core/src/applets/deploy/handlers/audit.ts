import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// The read-only audit (deploy Phase 4 plan §3.3). It lands in WP 15.24 (Phase 4 PR 6); until then both methods reject
// UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.24', ['deploy.audit.run', 'deploy.audit.last']),
});
