import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

export default defineHandlers({
  'monitor.eol.list': (params, { services }) => monitorService(services).eol(params),
});
