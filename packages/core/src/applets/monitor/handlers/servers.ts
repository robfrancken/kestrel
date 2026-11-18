import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

// Monitor applet design §4.13: the watched Servers. focus and unfocus are tied to the calling window, which the
// service forgets when it goes away.
export default defineHandlers({
  'monitor.servers.list': (_params, { services }) => monitorService(services).list(),
  'monitor.servers.watch': (params, { services, origin }) => monitorService(services).watch(params, origin),
  'monitor.servers.unwatch': (params, { services }) => monitorService(services).unwatch(params),
  'monitor.servers.setLogin': (params, { services, origin }) =>
    monitorService(services).setLogin(params, origin),
  'monitor.servers.get': (params, { services }) => monitorService(services).get(params),
  'monitor.servers.focus': (params, { services, origin }) =>
    monitorService(services).focus(params, origin, true),
  'monitor.servers.unfocus': (params, { services, origin }) =>
    monitorService(services).focus(params, origin, false),
  'monitor.servers.mute': (params, { services }) => monitorService(services).mute(params),
  'monitor.servers.deleteData': (params, { services }) => monitorService(services).deleteData(params),
  'monitor.servers.check': (params, { services, origin }) => monitorService(services).check(params, origin),
});
