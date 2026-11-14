import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Monitor applet design §4.9, MON-34 (2.61.0): restarting the services needrestart lists, through {applet.deploy}'s
// engine (upkeep.ts).
export default defineHandlers({
  'monitor.restart.plan': ({ serverId, units }, { services, origin, signal }) =>
    monitorService(services).planChange(serverId, { area: 'restart', units }, origin, signal),
  'monitor.restart.apply': (params, { services, origin, signal }) =>
    monitorService(services).applyChange('restart', params, origin, signal),
});
