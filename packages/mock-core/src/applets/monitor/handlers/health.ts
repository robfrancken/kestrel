import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.health.series': ({ serverId }) => notFound('server', serverId),
});
