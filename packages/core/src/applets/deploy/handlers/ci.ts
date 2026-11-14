import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Push-to-deploy (deploy Phase 4 plan §3.6; DEPLOY-43): a forced-command key and the deploy script on the Server, for
// one approval at the `deploy` rung, and a workflow file on the user's press. The private key goes only to
// main.copySecret: no result here carries it.

const ci = (services: Parameters<typeof deployService>[0]) => deployService(services).ci;

export default defineHandlers({
  'deploy.ci.status': (params, { services, origin, signal }) => ci(services).status(params, origin, signal),
  'deploy.ci.plan': (params, { services, origin, signal }) => ci(services).plan(params, origin, signal),
  'deploy.ci.apply': ({ planId, hash }, { services, origin, signal }) =>
    ci(services).apply(planId, hash, origin, signal),
  'deploy.ci.discard': ({ planId }, { services }) => ci(services).discard(planId),
  'deploy.ci.writeWorkflow': (params, { services, origin, signal }) =>
    ci(services).writeWorkflow(params, origin, signal),
});
