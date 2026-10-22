import { BranchNameSchema, MAX_BRANCH_REFS, suiteError, type BranchRefs } from '@suite/contracts';

import { mainCheckout, type PlanDeps } from './plan-common';

// The Run branch dialog's suggestions (sites.branches.refs, ROB-164): the branches of the repository a create plan
// reads, and origin's that it would fetch. Refs only, no fetch: origin's are what its last fetch saw.

const LOCAL = 'refs/heads/';
const ORIGIN = 'refs/remotes/origin/';

/**
 * Splits `git for-each-ref` names (most recent commit first) into local branches and origin's, keeping only branch
 * names (BranchNameSchema). A branch of origin's that is local too is left out, and so is origin's HEAD.
 */
export function branchRefsFrom(refnames: readonly string[]): BranchRefs {
  const local: string[] = [];
  const remote: string[] = [];
  for (const refname of refnames) {
    const [list, name] = refname.startsWith(LOCAL)
      ? [local, refname.slice(LOCAL.length)]
      : refname.startsWith(ORIGIN)
        ? [remote, refname.slice(ORIGIN.length)]
        : [null, ''];
    if (list !== null && name !== 'HEAD' && BranchNameSchema.safeParse(name).success) list.push(name);
  }
  const isLocal = new Set(local);
  return {
    local: local.slice(0, MAX_BRANCH_REFS),
    remote: remote.filter((name) => !isLocal.has(name)).slice(0, MAX_BRANCH_REFS),
  };
}

/** sites.branches.refs: NOT_FOUND for an unknown Project; none when its folder isn't in a git repository. */
export async function branchRefs(
  projectId: string,
  deps: Pick<PlanDeps, 'store' | 'git' | 'realpath'>,
): Promise<BranchRefs> {
  const project = deps.store.projects.get(projectId);
  if (!project) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  const { repository } = await mainCheckout(project, deps);
  return repository === null
    ? { local: [], remote: [] }
    : branchRefsFrom(await deps.git.branches(repository));
}
