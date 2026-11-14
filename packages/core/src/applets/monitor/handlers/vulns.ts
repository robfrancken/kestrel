import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.6 and §4.15 (2.59.0): the data feeds and the vulnerability findings. WP 16.11 builds them;
// until then they reject UNSUPPORTED, and nothing is fetched.
export default pendingHandlers('16.11', [
  'monitor.feeds.status',
  'monitor.feeds.refresh',
  'monitor.vulns.list',
  'monitor.vulns.get',
  'monitor.vulns.ignore',
  'monitor.vulns.unignore',
]);
