import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

export default defineHandlers({
  'monitor.updates.get': (params, { services }) => monitorService(services).updates(params),
});
