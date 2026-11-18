import { defineHandlers } from '#core/server/handlers';
import { sitesService } from '../service';

// Process logs (local sites design §5.2, SITES-4): paged backwards, followed by the windows that ask, cleared.

export default defineHandlers({
  'sites.logs.read': ({ siteId, process, before, limit }, { services }) =>
    sitesService(services).readLog(siteId, process, before, limit),
  'sites.logs.follow': ({ siteId, process }, { services, origin }) =>
    sitesService(services).followLog(siteId, process, origin),
  'sites.logs.unfollow': ({ siteId, process }, { services, origin }) =>
    sitesService(services).unfollowLog(siteId, process, origin),
  'sites.logs.clear': ({ siteId, process }, { services }) => sitesService(services).clearLog(siteId, process),
});
