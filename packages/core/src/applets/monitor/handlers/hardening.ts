import { defineHandlers } from '#core/server/handlers';
import { monitorService } from '../instance';

export default defineHandlers({
  'monitor.hardening.list': (params, { services }) => monitorService(services).hardening(params),
  'monitor.certificates.list': (params, { services }) => monitorService(services).certificates(params),
});
