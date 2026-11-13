import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.servers.list': () => ({ watched: [], available: [] }),
  'monitor.servers.watch': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.unwatch': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.setLogin': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.get': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.focus': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.unfocus': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.mute': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.deleteData': ({ serverId }) => notFound('server', serverId),
  'monitor.servers.check': ({ serverId }) => notFound('server', serverId),
});
