import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Monitor applet design §4.13: log sources and lines. live is tied to the calling window: its lines arrive as
// monitor.logs.appended.
export default defineHandlers({
  'monitor.logs.sources': (params, { services }) => monitorService(services).sources(params),
  'monitor.logs.setSource': (params, { services }) => monitorService(services).setSource(params),
  'monitor.logs.addSource': (params, { services }) => monitorService(services).addSource(params),
  'monitor.logs.removeSource': (params, { services }) => monitorService(services).removeSource(params),
  'monitor.logs.search': (params, { services }) => monitorService(services).search(params),
  'monitor.logs.live': (params, { services, origin }) => monitorService(services).live(params, origin),
});
