import { runtimeInternals } from '../runtime/internals';
import { defineHandlers } from '../server/handlers';

// notifications.* (suite principles §7), onto the notifications service.
export default defineHandlers({
  'notifications.list': (_params, { services }) => runtimeInternals(services).notifications.list(),
  'notifications.markRead': ({ ids }, { services }) => runtimeInternals(services).notifications.markRead(ids),
});
