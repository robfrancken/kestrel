import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.11 and §4.13: alerts and each server's rule switches. WP 16.5 implements these; until then
// they reject UNSUPPORTED.
export default pendingHandlers('16.5', [
  'monitor.alerts.list',
  'monitor.alerts.snooze',
  'monitor.rules.setForServer',
]);
