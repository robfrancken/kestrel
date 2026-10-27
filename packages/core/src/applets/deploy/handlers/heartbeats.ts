import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// Heartbeats (deploy Phase 4 plan §3.5): the URL is set write-only here, and the timers are change sets. They land in WP
// 15.25 (Phase 4 PR 9); until then both methods reject UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.25', ['deploy.heartbeats.list', 'deploy.heartbeats.setUrl']),
});
