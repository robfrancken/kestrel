import { defineHandlers } from '#core/server/handlers';
import { discoverRuntimes } from '#core/runtimes';
import { sitesService } from '../service';

// sites.* records, detection, runtimes, the health ladder and its fixes (local sites design §4.2, §10.4, SITES-1,
// SITES-2, SITES-6, SITES-7, SITES-13).

export default defineHandlers({
  'sites.list': ({ projectId }, { services }) => sitesService(services).list(projectId),
  'sites.get': ({ siteId }, { services }) => sitesService(services).get(siteId),
  'sites.detect': ({ rootPath }, { services }) => sitesService(services).detect(rootPath),
  'sites.create': (params, { services, origin, signal }) =>
    sitesService(services).create(params, origin, signal),
  'sites.update': ({ siteId, patch }, { services, origin, signal }) =>
    sitesService(services).update(siteId, patch, origin, signal),
  'sites.remove': ({ siteId }, { services }) => sitesService(services).remove(siteId),
  'sites.runtimes': ({ refresh }) => discoverRuntimes(refresh === undefined ? {} : { refresh }),
  'sites.checks': ({ siteId, migrations }, { services, origin, signal }) =>
    sitesService(services).checks(siteId, migrations === true, origin, signal),
  'sites.fixCheck': ({ siteId, action }, { services, origin, signal }) =>
    sitesService(services).fixCheck(siteId, action, origin, signal),
});
