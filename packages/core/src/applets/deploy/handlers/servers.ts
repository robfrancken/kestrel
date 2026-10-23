import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// The Server page's probe and managed state (deploy Phase 2 plan §3.2, §3.3). The probe lands in WP 15.11a (Phase 2
// PR 8) and the state in WP 15.11b (PR 9); until then both reject UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.11a', ['deploy.servers.probe']),
  ...pendingHandlers('15.11b', ['deploy.servers.state']),
});
