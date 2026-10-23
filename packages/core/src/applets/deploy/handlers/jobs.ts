import { pendingHandlers } from '#core/server/handlers';

// Server change jobs (deploy Phase 2 plan §3.1): detached on the Server, followed, cancelled and re-attached. They land
// in WP 15.11a (Phase 2 PR 8); until then they reject UNSUPPORTED.

export default pendingHandlers('15.11a', [
  'deploy.jobs.list',
  'deploy.jobs.get',
  'deploy.jobs.watch',
  'deploy.jobs.unwatch',
  'deploy.jobs.cancel',
  'deploy.jobs.log',
]);
