import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.logs.sources': ({ serverId }) => notFound('server', serverId),
  'monitor.logs.setSource': ({ serverId }) => notFound('server', serverId),
  'monitor.logs.addSource': ({ serverId }) => notFound('server', serverId),
  'monitor.logs.removeSource': ({ serverId }) => notFound('server', serverId),
  'monitor.logs.search': ({ serverId }) => notFound('server', serverId),
  'monitor.logs.live': ({ serverId }) => notFound('server', serverId),
});
