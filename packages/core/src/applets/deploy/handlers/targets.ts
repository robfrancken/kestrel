import { pendingHandlers } from '#core/server/handlers';

// Targets, checks, the server's releases and its lock (deploy applet design §3.7–§3.8): frozen by WP 15.1, built in
// WP 15.3.
export default pendingHandlers('15.3', [
  'deploy.targets.list',
  'deploy.inspect',
  'deploy.releases.list',
  'deploy.lock.break',
]);
