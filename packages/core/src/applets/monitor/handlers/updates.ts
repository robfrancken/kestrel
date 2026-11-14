import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// monitor.updates.* (monitor applet design §4.4, §4.9). `plan` and `apply` (MON-32, 2.61.0) go through
// {applet.deploy}'s engine: WP 16.19 builds them, on WP 16.18's areas; until then they reject UNSUPPORTED.
export default {
  ...defineHandlers({
    'monitor.updates.get': (params, { services }) => monitorService(services).updates(params),
  }),
  ...pendingHandlers('16.19', ['monitor.updates.plan', 'monitor.updates.apply']),
};
