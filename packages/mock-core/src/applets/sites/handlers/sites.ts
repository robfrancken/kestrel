import { defineMockHandlers } from '#mock-core/runtime/define';
import { detect, nodeRuntimes, phpRuntimes } from '../detect';
import { checks, createSite, fixCheck, listSites, removeSite, updateSite } from '../sites';
import { portPicker, siteRecord, siteView } from '../store';

// sites.* records, detection, runtimes and checks (local sites design §4.2). The mock takes any path: main's
// folder-dialog grants (ROB-121) are the core's to check.

export default defineMockHandlers({
  'sites.list': ({ projectId }, { mock }) => listSites(mock, projectId),
  'sites.get': ({ siteId }, { mock }) => siteView(mock, siteRecord(mock, siteId)),
  'sites.detect': ({ rootPath }, { mock }) => detect(mock, rootPath, portPicker(mock)),
  'sites.create': (params, { mock }) => createSite(mock, params),
  'sites.update': ({ siteId, patch }, { mock }) => updateSite(mock, siteId, patch),
  'sites.remove': ({ siteId }, { mock }) => removeSite(mock, siteId),
  'sites.runtimes': (_params, { mock }) => ({ php: phpRuntimes(mock), node: nodeRuntimes() }),
  'sites.checks': ({ siteId, migrations }, { mock }) => checks(mock, siteId, migrations),
  'sites.fixCheck': ({ siteId, action }, { mock, origin, signal }) =>
    fixCheck(mock, siteId, action, origin, signal),
});
