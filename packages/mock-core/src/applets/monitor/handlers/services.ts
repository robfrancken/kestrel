import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.services.list': ({ serverId }) => notFound('server', serverId),
  'monitor.services.pin': ({ serverId }) => notFound('server', serverId),
});
