import { defineMockHandlers } from '../runtime/define';
import { markNotificationsRead } from '../runtime/notifications';

// notifications.* (suite principles §7).
export default defineMockHandlers({
  'notifications.list': (_params, { mock }) => structuredClone(mock.notifications),
  'notifications.markRead': ({ ids }, { mock }) => markNotificationsRead(mock, ids),
});
