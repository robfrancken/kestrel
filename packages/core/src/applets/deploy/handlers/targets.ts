import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Targets, checks, the server's releases and its lock (deploy applet design §3.7–§3.8). Checks and reads never run a
// recipe line; breaking a lock walks the `write` rung.

export default defineHandlers({
  'deploy.targets.list': ({ projectId }, { services }) => deployService(services).targets(projectId),
  'deploy.inspect': (params, { services, origin, signal }) =>
    deployService(services).inspect(params, origin, signal),
  'deploy.releases.list': (params, { services, origin, signal }) =>
    deployService(services).releases(params, origin, signal),
  'deploy.lock.break': (params, { services, origin, signal }) =>
    deployService(services).breakLock(params, origin, signal),
});
