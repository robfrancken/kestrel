import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Monitor applet design §4.11 and §4.13: alerts and each Server's rule switches.
export default defineHandlers({
  'monitor.alerts.list': (params, { services }) => monitorService(services).alerts(params),
  'monitor.alerts.snooze': (params, { services }) => monitorService(services).snooze(params),
  'monitor.rules.setForServer': (params, { services }) => monitorService(services).setRule(params),
});
