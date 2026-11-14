import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

export default defineHandlers({
  'monitor.errors.list': (params, { services }) => monitorService(services).errors(params),
  'monitor.errors.get': (params, { services }) => monitorService(services).errorGroup(params),
  'monitor.errors.setStatus': (params, { services }) => monitorService(services).setErrorStatus(params),
});
