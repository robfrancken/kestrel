import { pendingHandlers } from '#core/server/handlers';

// Deploys, rollbacks and their runs (deploy applet design §3.4–§3.8): frozen by WP 15.1, built in WP 15.3 on WP 15.2's
// runner.
export default pendingHandlers('15.3', [
  'deploy.start',
  'deploy.rollback',
  'deploy.approve',
  'deploy.refreshPlan',
  'deploy.cancel',
  'deploy.runs.list',
  'deploy.runs.get',
  'deploy.runs.watch',
  'deploy.runs.unwatch',
  'deploy.runs.log',
]);
