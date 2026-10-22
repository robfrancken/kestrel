import { pendingHandlers } from '#core/server/handlers';

// The deploy key created on the Server, and trusting the git host by the fingerprint the user saw (deploy Phase 2 plan
// §3.6). They land in WP 15.10a (Phase 2 PR 5); until then they reject UNSUPPORTED.

export default pendingHandlers('15.10a', [
  'deploy.repoKey.get',
  'deploy.repoKey.create',
  'deploy.repoKey.trustHost',
]);
