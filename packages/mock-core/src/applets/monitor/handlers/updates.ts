import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.updates.get': ({ serverId }) => notFound('server', serverId),
});
