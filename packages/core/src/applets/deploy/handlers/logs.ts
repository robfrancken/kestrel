import { defineHandlers, pendingHandlers } from '#core/server/handlers';

// Logs (deploy Phase 4 plan §3.2): an environment's sources on its Server, read and followed, never stored. They land in
// WP 15.23 (Phase 4 PR 4); until then every method rejects UNSUPPORTED.

export default defineHandlers({
  ...pendingHandlers('15.23', [
    'deploy.logs.sources',
    'deploy.logs.read',
    'deploy.logs.follow',
    'deploy.logs.unfollow',
  ]),
});
