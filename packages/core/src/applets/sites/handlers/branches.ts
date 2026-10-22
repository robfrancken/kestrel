import { defineHandlers, pendingHandlers } from '#core/server/handlers';
import { branchesService } from '../branches/service';

// Run branch (local sites design §9, SITES-8, SITES-9): plan, apply, cancel (only the applying window) and get, the
// seam `review` runs a pull request through.

export default defineHandlers({
  'sites.branches.plan': (request, { services }) => branchesService(services).plan(request),
  'sites.branches.apply': ({ planId, typed }, { services, origin, signal }) =>
    branchesService(services).apply(planId, typed, origin, signal),
  'sites.branches.cancel': ({ runId }, { services, origin }) => {
    branchesService(services).cancel(runId, origin);
    return Promise.resolve(null);
  },
  'sites.branches.get': ({ projectId, branch }, { services }) =>
    branchesService(services).get(projectId, branch),
  ...pendingHandlers('13.12', ['sites.branches.refs']),
});
