import type { BranchPlanRequest } from '@suite/contracts';

import { createPlan } from './create-plan';
import type { BuiltPlan, PlanDeps } from './plan-common';
import { sitePlan } from './site-plan';

// Local sites design §9.2 ("what you review is what runs"): a plan reads only (no fetch, no writes) and says exactly
// what a run will do: its steps and their commands, the .env keys it changes, the SQL and the gate's answer, the rung
// it asks. Apply builds the plan again from the same request and runs it only when the id is the same. Each plan comes
// with its job (job.ts), made from the same reads.

export { ROUTER_PORT, type BuiltPlan, type PlanDeps } from './plan-common';

/** sites.branches.plan: reads only. */
export const buildPlan = (request: BranchPlanRequest, deps: PlanDeps): Promise<BuiltPlan> =>
  request.kind === 'create' ? createPlan(request, deps) : sitePlan(request, deps);
