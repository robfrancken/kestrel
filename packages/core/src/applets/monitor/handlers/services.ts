import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

export default defineHandlers({
  'monitor.services.list': (params, { services }) => monitorService(services).services(params),
  'monitor.services.pin': (params, { services }) => monitorService(services).pin(params),
});
