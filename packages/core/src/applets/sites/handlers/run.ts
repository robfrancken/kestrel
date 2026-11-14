import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// Start, restart and stop (local sites design §5, SITES-3, SITES-5). A start answers once its processes are spawned;
// readiness and trouble arrive as sites.state, never as a rejection.

export default defineHandlers({
  'sites.start': ({ siteId, process }, { services, origin, signal }) =>
    sitesService(services).start(siteId, process, origin, signal),
  'sites.restart': ({ siteId, process }, { services, origin, signal }) =>
    sitesService(services).restart(siteId, process, origin, signal),
  'sites.stop': ({ siteId, process }, { services }) => sitesService(services).stop(siteId, process),
});
