import { defineMockHandlers } from '#mock-core/runtime/define';
import { applyBranch, branchRefsOf, branchSiteOf, cancelBranch, planBranch } from '../branches';
import { adoptWorktree, listWorktrees } from '../worktrees';

// Run branch (local sites design §9): the seam `review` builds against until WP 13.7 lands it in the core. Phase 3
// (plan §3.6): worktrees made elsewhere, and adopting one.

export default defineMockHandlers({
  'sites.branches.plan': (request, { mock }) => planBranch(mock, request),
  'sites.branches.apply': (params, { mock, origin, signal }) => applyBranch(mock, params, origin, signal),
  'sites.branches.cancel': ({ runId }, { mock, origin }) => cancelBranch(mock, runId, origin),
  'sites.branches.get': ({ projectId, branch }, { mock }) => branchSiteOf(mock, projectId, branch),
  'sites.branches.refs': ({ projectId }, { mock }) => branchRefsOf(mock, projectId),
  'sites.branches.worktrees': ({ projectId }, { mock }) => listWorktrees(mock, projectId),
  'sites.branches.adopt': ({ projectId, path }, { mock }) => adoptWorktree(mock, projectId, path),
});
