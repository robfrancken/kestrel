import { SERVICE_LOG_LINES } from '@suite/contracts';

import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { siteServicesOf } from '../services/service';

// A site's services through Docker Compose or Sail (local sites design §8, SITES-12): list, start, stop and one-shot
// logs (WP 13.10a), and services added to {brand}'s own compose file (WP 13.10b). Copying .env lines with a hidden
// value (B8, 2.78.0) is UNSUPPORTED until WP 13.25; the mock answers it.

export default defineHandlers({
  ...pendingHandlers('13.25', ['sites.services.copyEnv']),
  'sites.services.list': ({ siteId }, { services }) => siteServicesOf(services).list(siteId),
  'sites.services.start': ({ siteId, services: names, allowLan }, { services, origin, signal }) =>
    siteServicesOf(services).start(siteId, names, allowLan === true, origin, signal),
  'sites.services.stop': ({ siteId, services: names }, { services }) =>
    siteServicesOf(services).stop(siteId, names),
  'sites.services.logs': ({ siteId, service, tail }, { services }) =>
    siteServicesOf(services).logs(siteId, service, tail ?? SERVICE_LOG_LINES),
  'sites.services.add': ({ siteId, kinds }, { services, origin, signal }) =>
    siteServicesOf(services).add(siteId, kinds, origin, signal),
});
