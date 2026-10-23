import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// The deploy key created on the Server, and trusting the git host by the fingerprint the user saw (deploy Phase 2 plan
// §3.6). Creating and trusting walk the `write` rung.

export default defineHandlers({
  'deploy.repoKey.get': (params, { services, origin, signal }) =>
    deployService(services).repoKey.get(params, origin, signal),
  'deploy.repoKey.create': (params, { services, origin, signal }) =>
    deployService(services).repoKey.create(params, origin, signal),
  'deploy.repoKey.trustHost': (params, { services, origin, signal }) =>
    deployService(services).repoKey.trustHost(params, origin, signal),
});
