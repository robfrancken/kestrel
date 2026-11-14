import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// monitor.updates.* (monitor applet design §4.4, §4.9). `plan` and `apply` (MON-32, 2.61.0) go through
// {applet.deploy}'s engine over the server-changes seam (upkeep.ts).
export default defineHandlers({
  'monitor.updates.get': (params, { services }) => monitorService(services).updates(params),
  'monitor.updates.plan': ({ serverId, packages }, { services, origin, signal }) =>
    monitorService(services).planChange(serverId, { area: 'updates', packages }, origin, signal),
  'monitor.updates.apply': (params, { services, origin, signal }) =>
    monitorService(services).applyChange('updates', params, origin, signal),
});
