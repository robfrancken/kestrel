import type { ExplainPlan } from '@suite/contracts';

import { extraOf, firstText, jsonTree, parsePlan, stepShape, topStep, type StepFields } from './json-tree';
import { count, isObject, own, type Aliases, type Json } from './shared';

// MariaDB's EXPLAIN FORMAT=JSON and ANALYZE FORMAT=JSON into ExplainPlan (WP 5.9 plan, Task D2). ANALYZE adds the
// `r_` numbers: rows per loop, loops, and the time a step took. A table reports its time as the table's and the rest,
// other steps as one total.

const DATA = new Set(['r_engine_stats', 'query_optimization']);
/** Keys that become ExplainNode fields, so `extra` doesn't repeat them. */
const MAPPED = new Set(['table_name', 'access_type', 'rows', 'r_rows', 'r_loops', 'r_total_time_ms', 'cost']);
const DETAIL_KEYS = ['attached_condition', 'index_condition', 'sort_key', 'message'];

function timeMs(step: Json): number | null {
  const total = count(own(step, 'r_total_time_ms'));
  if (total !== null) return total;
  const parts = [count(own(step, 'r_table_time_ms')), count(own(step, 'r_other_time_ms'))];
  return parts.every((part) => part === null)
    ? null
    : parts.reduce<number>((sum, part) => sum + (part ?? 0), 0);
}

const fieldsWith =
  (aliases: Aliases, analyzed: boolean): StepFields =>
  (key, step, data) => ({
    ...stepShape(key, step, aliases),
    detail: firstText(step, DETAIL_KEYS),
    estimatedRows: count(own(step, 'rows')),
    actualRows: analyzed ? count(own(step, 'r_rows')) : null,
    loops: analyzed ? count(own(step, 'r_loops')) : null,
    startupCost: null,
    // MariaDB 11.0 and later.
    totalCost: count(own(step, 'cost')),
    actualTimeMs: analyzed ? timeMs(step) : null,
    buffers: null,
    spilled: null,
    extra: extraOf(step, MAPPED, data),
  });

/**
 * The plan in `json`, the one cell EXPLAIN FORMAT=JSON (`analyzed` false) or ANALYZE FORMAT=JSON returns. `aliases`
 * resolve the table names the plan shows. Throws INTERNAL for text that isn't a JSON object.
 */
export function normalizeMariadbJson(
  json: string,
  analyzed: boolean,
  aliases: Aliases = new Map(),
): ExplainPlan {
  const doc = parsePlan(json);
  const [key, step] = topStep(doc);
  const optimization = own(doc, 'query_optimization');
  return {
    engine: 'mariadb',
    analyzed,
    root: jsonTree(key, step, DATA, fieldsWith(aliases, analyzed)),
    planningMs: analyzed && isObject(optimization) ? count(own(optimization, 'r_total_time_ms')) : null,
    executionMs: analyzed ? count(own(step, 'r_total_time_ms')) : null,
    raw: { format: 'json', text: json },
    highlights: [],
    truncated: false,
  };
}
