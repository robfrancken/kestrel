import { pendingHandlers } from '#core/server/handlers';

// Monitor applet design §4.6 (2.59.0): scans and the inventory. WP 16.10 builds them; until then they reject UNSUPPORTED.
export default pendingHandlers('16.10', [
  'monitor.scans.run',
  'monitor.scans.get',
  'monitor.scans.list',
  'monitor.inventory.list',
]);
