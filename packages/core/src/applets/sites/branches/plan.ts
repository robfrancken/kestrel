import type { BranchPlanRequest } from '@suite/contracts';

import { createPlan } from './create-plan';
import type { BuiltPlan, PlanDeps } from './plan-common';
import { sitePlan } from './site-plan';
import type { PlanIds } from './snapshots';
import { updatePlan } from './update-plan';

// Local sites design §9.2 ("what you review is what runs"): a plan reads only (no fetch, no writes) and says exactly
// what a run will do: its steps and their commands, the .env keys it changes, the SQL and the gate's answer, the rung
// it asks. Apply builds the plan again from the same request and runs it only when the id is the same. Each plan comes
// with its job (job.ts), made from the same reads.

export { type BuiltPlan, type PlanDeps } from './plan-common';

/**
 * sites.branches.plan: reads only. `ids` are what its snapshot engine actions are built with (WP 13.19d): apply builds
 * again with the plan's own, so the steps it shows are the ones its id binds.
 */
export function buildPlan(
  request: BranchPlanRequest,
  deps: PlanDeps,
  ids: PlanIds = new Map(),
): Promise<BuiltPlan> {
  switch (request.kind) {
    case 'create':
      return createPlan(request, deps, ids);
    case 'update':
      return updatePlan(request, deps);
    default:
      return sitePlan(request, deps, ids);
  }
}
