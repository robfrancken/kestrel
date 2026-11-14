import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.10, MON-35–MON-37 (2.61.0): the watcher (the `monitorWatcher` area) and its channels,
// whose addresses are taken write-only. WP 16.20 builds them; until then they reject UNSUPPORTED, and no address is
// kept.
export default pendingHandlers('16.20', [
  'monitor.watcher.get',
  'monitor.watcher.plan',
  'monitor.watcher.remove',
  'monitor.watcher.apply',
  'monitor.channels.setWebhook',
  'monitor.channels.setEmail',
  'monitor.channels.clear',
]);
