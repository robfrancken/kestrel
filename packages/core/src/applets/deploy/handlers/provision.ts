import { defineHandlers } from '#core/server/handlers';
import { deployService } from '../service';

// Provisioning (deploy Phase 3 plan §3.1–§3.3): the read-only check, the plan, one approval for its hash, and the run,
// whose module jobs are ordinary server jobs (deploy.jobs.*). get only reads a run (review of #315); resume is the
// explicit Continue, and never approves anything.

const provision = (services: Parameters<typeof deployService>[0]) => deployService(services).provision;

export default defineHandlers({
  'deploy.provision.check': ({ serverId }, { services, origin, signal }) =>
    provision(services).check(serverId, origin, signal),
  'deploy.provision.plan': (params, { services, origin, signal }) =>
    provision(services).plan(params, origin, signal),
  'deploy.provision.apply': ({ planId, hash }, { services, origin, signal }) =>
    provision(services).runs.apply(planId, hash, origin, signal),
  'deploy.provision.discard': ({ planId }, { services }) => provision(services).discard(planId),
  'deploy.provision.get': ({ provisionId }, { services, origin }) =>
    provision(services).runs.get(provisionId, origin),
  'deploy.provision.resume': ({ provisionId }, { services, origin }) =>
    provision(services).runs.resume(provisionId, origin),
  'deploy.provision.list': (params, { services }) => provision(services).runs.list(params),
  'deploy.provision.cancel': ({ provisionId }, { services, origin }) =>
    provision(services).runs.cancel(provisionId, origin),
});
