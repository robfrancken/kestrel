import { defineMockHandlers } from '#mock-core/runtime/define';
import { breakLock, inspect, listReleases, listTargets } from '../server';

// deploy.targets.list, deploy.inspect, deploy.releases.list and deploy.lock.break (deploy applet design §3.7, §3.8):
// the Project's environments and what their fake Servers hold.

export default defineMockHandlers({
  'deploy.targets.list': ({ projectId }, { mock }) => listTargets(mock, projectId),
  'deploy.inspect': ({ projectId, environmentKey }, { mock }) => inspect(mock, projectId, environmentKey),
  'deploy.releases.list': ({ projectId, environmentKey }, { mock }) =>
    listReleases(mock, projectId, environmentKey),
  'deploy.lock.break': (params, { mock, origin, signal }) => breakLock(mock, params, origin, signal),
});
