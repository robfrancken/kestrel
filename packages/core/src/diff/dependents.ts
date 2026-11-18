import type { SqlDialect } from '@suite/sql-tools';

import type { TextObject } from './model';
import type { ScriptSource } from './plan';
import { referencedNames } from './tokens';

// Views that pin what the script changes (WP 5.12 §2.4, phase 2): Postgres refuses to drop or retype what a view reads,
// so a view over a dropped or recreated object, or over a table whose column changes type, is dropped first and created
// again after. A view over something the script drops for good stays dropped.

export interface Dependent {
  view: TextObject;
  /** The changed object it depends on. */
  reason: string;
  recreate: boolean;
}

/**
 * The target's views to drop around the selection, with what each depends on. `pinned` holds the tables whose
 * columns the script alters; it grows with every dependent found, so views over views are found too.
 */
export function dependentViews(
  held: ScriptSource,
  chosen: ReadonlySet<string>,
  pinned: Set<string>,
  dialect: SqlDialect,
): Dependent[] {
  const handled = new Set<string>();
  const gone = new Set<string>();
  for (const [id, planned] of held.planned) {
    if (!chosen.has(id) || planned.failure !== null) continue;
    const { plan } = planned;
    if (plan.type === 'dropTable') {
      pinned.add(plan.table.ref.name);
      gone.add(plan.table.ref.name);
    }
    if (plan.type === 'text' && plan.target && planned.item.kind !== 'sequence') {
      handled.add(plan.target.ref.name);
      pinned.add(plan.target.ref.name);
      if (!plan.source) gone.add(plan.target.ref.name);
    }
    if (plan.type === 'enum' && plan.source && plan.target)
      for (const use of plan.uses) pinned.add(use.table.name);
  }
  const reasons = new Map<string, string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const view of held.target.views) {
      const name = view.ref.name;
      if (handled.has(name) || reasons.has(name)) continue;
      const reason = [...referencedNames(view.ddl, dialect)].find((n) => n !== name && pinned.has(n));
      if (reason === undefined) continue;
      reasons.set(name, reason);
      pinned.add(name);
      if (gone.has(reason)) gone.add(name);
      grew = true;
    }
  }
  return held.target.views.flatMap((view) => {
    const reason = reasons.get(view.ref.name);
    return reason === undefined ? [] : [{ view, reason, recreate: !gone.has(view.ref.name) }];
  });
}
