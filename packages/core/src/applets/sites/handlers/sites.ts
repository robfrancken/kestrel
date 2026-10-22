import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { discoverRuntimes } from '#core/runtimes';
import { sitesService } from '../service';

// sites.* records, detection, runtimes and checks (local sites design §4.2, SITES-1, SITES-2, SITES-6, SITES-7).

export default defineHandlers({
  ...pendingHandlers('13.9', ['sites.fixCheck']),
  'sites.list': ({ projectId }, { services }) => sitesService(services).list(projectId),
  'sites.get': ({ siteId }, { services }) => sitesService(services).get(siteId),
  'sites.detect': ({ rootPath }, { services }) => sitesService(services).detect(rootPath),
  'sites.create': (params, { services, origin, signal }) =>
    sitesService(services).create(params, origin, signal),
  'sites.update': ({ siteId, patch }, { services, origin, signal }) =>
    sitesService(services).update(siteId, patch, origin, signal),
  'sites.remove': ({ siteId }, { services }) => sitesService(services).remove(siteId),
  'sites.runtimes': ({ refresh }) => discoverRuntimes(refresh === undefined ? {} : { refresh }),
  'sites.checks': ({ siteId }, { services }) => sitesService(services).checks(siteId),
});
