import { defineHandlers } from '#core/server/handlers';
import { deployLogs } from '../logs/service';

// Logs (deploy Phase 4 plan §3.2): an environment's sources on its Server, read and followed, never stored. A read's
// lines are the Server's own text, masked there and redacted by the core: they go to the asking window only.

export default defineHandlers({
  'deploy.logs.sources': async (params, { services, origin, signal }) => ({
    sources: await deployLogs(services).sources(params, origin, signal),
  }),
  'deploy.logs.read': (params, { services, origin, signal }) =>
    deployLogs(services).read(params, origin, signal),
  'deploy.logs.follow': (params, { services, origin, signal }) =>
    deployLogs(services).follow(params, origin, signal),
  'deploy.logs.unfollow': ({ followId }, { services, origin }) => {
    deployLogs(services).unfollow(followId, origin);
  },
});
