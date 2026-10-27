import { defineHandlers } from '#core/server/handlers';
import { branchesService } from '../branches/service';

// Run branch (local sites design §9, SITES-8, SITES-9): plan, apply, cancel (only the applying window) and get, the
// seam `review` runs a pull request through; refs, the Run branch dialog's suggestions; and (Phase 3 plan §3.6)
// listing and adopting worktrees made elsewhere.

export default defineHandlers({
  'sites.branches.plan': (request, { services, origin, signal }) =>
    branchesService(services).plan(request, origin, signal),
  'sites.branches.apply': ({ planId, typed }, { services, origin, signal }) =>
    branchesService(services).apply(planId, typed, origin, signal),
  'sites.branches.cancel': ({ runId }, { services, origin }) => {
    branchesService(services).cancel(runId, origin);
    return Promise.resolve(null);
  },
  'sites.branches.get': ({ projectId, branch }, { services }) =>
    branchesService(services).get(projectId, branch),
  'sites.branches.refs': ({ projectId }, { services }) => branchesService(services).refs(projectId),
  'sites.branches.worktrees': ({ projectId }, { services }) => branchesService(services).worktrees(projectId),
  'sites.branches.adopt': ({ projectId, path }, { services }) =>
    branchesService(services).adopt(projectId, path),
});
