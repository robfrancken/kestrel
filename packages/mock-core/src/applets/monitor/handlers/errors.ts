import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.errors.list': ({ serverId }) =>
    serverId === undefined ? { groups: [], nextCursor: null } : notFound('server', serverId),
  'monitor.errors.get': ({ groupId }) => notFound('error group', groupId),
  'monitor.errors.setStatus': ({ groupId }) => notFound('error group', groupId),
});
