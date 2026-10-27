import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// Backup timers (deploy Phase 4 plan §3.4): their change sets are deploy.changes.*; this lists them. It lands in WP
// 15.25 (Phase 4 PR 7); until then it rejects UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.25', ['deploy.backups.list']),
});
