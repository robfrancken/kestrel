import type { ExplainPlan, ObjectRef } from '@suite/contracts';

import { copyTree, walk } from './tree';

// Relation refs on a driver's plan (WP 5.9 plan §2.3, Task E1). Drivers leave `connectionId` empty and, where the
// engine doesn't say, `database` null; the core knows both.

/** At most this many relation sizes are looked up for a plan's full scans. */
export const FULL_SCAN_LOOKUPS = 20;

/** One key per relation, which no `.` in a name can make ambiguous. */
export const relationKey = (ref: ObjectRef): string => JSON.stringify([ref.database, ref.schema, ref.name]);

/** `plan` with every relation on `connectionId`, and a null database filled with `database` (the session's). */
export function fillRelations(plan: ExplainPlan, connectionId: string, database: string | null): ExplainPlan {
  const { root } = copyTree(plan.root, (node) =>
    node.relation === null
      ? node
      : {
          ...node,
          relation: { ...node.relation, connectionId, database: node.relation.database ?? database },
        },
  );
  return { ...plan, root };
}

/** The distinct relations of the plan's full scans, in pre-order, at most FULL_SCAN_LOOKUPS. */
export function fullScanRelations(plan: ExplainPlan): ObjectRef[] {
  const found = new Map<string, ObjectRef>();
  walk(plan.root, (node) => {
    if (node.fullScan !== true || node.relation === null || found.size === FULL_SCAN_LOOKUPS) return;
    const key = relationKey(node.relation);
    if (!found.has(key)) found.set(key, node.relation);
  });
  return [...found.values()];
}
