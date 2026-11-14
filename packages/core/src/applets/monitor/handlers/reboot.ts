import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.9, MON-33 (2.61.0): a reboot through {applet.deploy}'s engine, waited for and checked.
// WP 16.19 builds it, on WP 16.18's `reboot` area; until then it rejects UNSUPPORTED, and nothing reaches a server.
export default pendingHandlers('16.19', [
  'monitor.reboot.plan',
  'monitor.reboot.apply',
  'monitor.reboot.cancel',
  'monitor.reboot.get',
]);
