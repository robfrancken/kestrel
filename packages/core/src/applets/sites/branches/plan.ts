import { suiteError, type BranchPlanRequest } from '@suite/contracts';

import { createPlan } from './create-plan';
import type { BuiltPlan, PlanDeps } from './plan-common';
import { sitePlan } from './site-plan';

// Local sites design §9.2 ("what you review is what runs"): a plan reads only (no fetch, no writes) and says exactly
// what a run will do: its steps and their commands, the .env keys it changes, the SQL and the gate's answer, the rung
// it asks. Apply builds the plan again from the same request and runs it only when the id is the same. Each plan comes
// with its job (job.ts), made from the same reads.

export { type BuiltPlan, type PlanDeps } from './plan-common';

/** sites.branches.plan: reads only. Moving a branch site to a new head lands in review Phase 2 PR 8. */
export function buildPlan(request: BranchPlanRequest, deps: PlanDeps): Promise<BuiltPlan> {
  if (request.kind === 'update')
    return Promise.reject(
      suiteError('UNSUPPORTED', 'Updating a branch site to a new head is not built yet (PR 8)'),
    );
  return request.kind === 'create' ? createPlan(request, deps) : sitePlan(request, deps);
}
