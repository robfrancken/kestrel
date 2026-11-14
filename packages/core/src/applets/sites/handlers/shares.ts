import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// Sharing (local sites Phase 3 plan §3.4, SITES-18): one running site on the LAN or through a tunnel, with an expiry
// and a share key (shares/service.ts). The key leaves only through start and link; setToken is write-only.

export default defineHandlers({
  'sites.shares.tools': (_params, { services }) => sitesService(services).shares.tools(),
  'sites.shares.start': (params, { services, origin, signal }) =>
    sitesService(services).shares.start(params, origin, signal),
  'sites.shares.link': ({ siteId }, { services }) => sitesService(services).shares.link(siteId),
  'sites.shares.stop': ({ siteId }, { services }) => sitesService(services).shares.stop(siteId),
  'sites.shares.setToken': ({ kind, token }, { services }) =>
    sitesService(services).shares.setToken(kind, token),
});
