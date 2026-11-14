import { defineMockHandlers } from '#mock-core/runtime/define';
import { copyEnv } from '../native';
import { addServices, listServices, serviceLogs, startServices, stopServices } from '../services';

// A site's services through Docker Compose or Sail (local sites design §8).

export default defineMockHandlers({
  'sites.services.list': ({ siteId }, { mock }) => listServices(mock, siteId),
  'sites.services.start': ({ siteId, services }, { mock, origin, signal }) =>
    startServices(mock, siteId, services, origin, signal),
  'sites.services.stop': ({ siteId, services }, { mock }) => stopServices(mock, siteId, services),
  'sites.services.add': ({ siteId, kinds }, { mock }) => addServices(mock, siteId, kinds),
  'sites.services.logs': ({ siteId, service, tail }, { mock }) => serviceLogs(mock, siteId, service, tail),
  'sites.services.copyEnv': ({ lines }) => copyEnv(lines),
});
