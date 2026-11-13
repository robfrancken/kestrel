import { defineMockHandlers } from '#mock-core/runtime/define';
import { notFound } from '../stub';

export default defineMockHandlers({
  'monitor.alerts.list': ({ serverId }) =>
    serverId === undefined ? { alerts: [], nextCursor: null } : notFound('server', serverId),
  'monitor.alerts.snooze': ({ alertId }) => notFound('alert', alertId),
  'monitor.rules.setForServer': ({ serverId }) => notFound('server', serverId),
});
