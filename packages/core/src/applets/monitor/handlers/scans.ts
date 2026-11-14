import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Monitor applet design §4.6, MON-21 and MON-23 (WP 16.10): scans of a watched Server or a local Project, and what
// the last one found installed. A scan's progress arrives as monitor.scan.changed.
export default defineHandlers({
  'monitor.scans.run': (params, { services }) => monitorService(services).runScan(params),
  'monitor.scans.get': (params, { services }) => monitorService(services).scan(params),
  'monitor.scans.list': (params, { services }) => monitorService(services).scans(params),
  'monitor.inventory.list': (params, { services }) => monitorService(services).inventory(params),
});
