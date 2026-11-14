import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

export default defineHandlers({
  'monitor.health.series': (params, { services }) => monitorService(services).series(params),
});
