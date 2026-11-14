import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Monitor applet design §4.9, MON-33 (2.61.0): a reboot through {applet.deploy}'s engine, a minute ahead, then waited
// for and checked; each state arrives as monitor.reboot.changed (upkeep.ts).
export default defineHandlers({
  'monitor.reboot.plan': ({ serverId }, { services, origin, signal }) =>
    monitorService(services).planChange(serverId, { area: 'reboot' }, origin, signal),
  'monitor.reboot.apply': (params, { services, origin, signal }) =>
    monitorService(services).applyChange('reboot', params, origin, signal),
  'monitor.reboot.cancel': (params, { services, origin, signal }) =>
    monitorService(services).cancelReboot(params, origin, signal),
  'monitor.reboot.get': (params, { services }) => monitorService(services).reboot(params),
});
