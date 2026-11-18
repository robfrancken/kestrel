import type { ExplainPlan } from '@suite/contracts';

import { extraOf, firstText, jsonTree, parsePlan, stepShape, topStep, type StepFields } from './json-tree';
import { count, own, type Aliases } from './shared';

// MySQL's EXPLAIN FORMAT=JSON into ExplainPlan (WP 5.9 plan, Task D2): a plan only, so no actual numbers. Costs and
// the filtered share come as text ('10087.25', '10.00').

const DATA = new Set(['cost_info']);
/** Keys that become ExplainNode fields, so `extra` doesn't repeat them. `used_columns` stays in `raw` only. */
const MAPPED = new Set(['table_name', 'access_type', 'used_columns']);
const DETAIL_KEYS = ['attached_condition', 'index_condition', 'message'];

const fieldsWith =
  (aliases: Aliases): StepFields =>
  (key, step, data) => {
    const examined = count(own(step, 'rows_examined_per_scan'));
    const filtered = count(own(step, 'filtered')) ?? 100;
    return {
      ...stepShape(key, step, aliases),
      detail: firstText(step, DETAIL_KEYS),
      // The rows each scan passes on; `rows_examined_per_scan` stays in `extra`.
      estimatedRows: examined === null ? null : (examined * filtered) / 100,
      actualRows: null,
      loops: null,
      startupCost: null,
      totalCost: count(data['cost_info.query_cost']) ?? count(data['cost_info.prefix_cost']),
      actualTimeMs: null,
      buffers: null,
      spilled: null,
      extra: extraOf(step, MAPPED, data),
    };
  };

/**
 * The plan in `json`, the one cell EXPLAIN FORMAT=JSON returns. `aliases` resolve the table names the plan shows.
 * Throws INTERNAL for text that isn't a JSON object.
 */
export function normalizeMysqlJson(json: string, aliases: Aliases = new Map()): ExplainPlan {
  const [key, step] = topStep(parsePlan(json));
  return {
    engine: 'mysql',
    analyzed: false,
    root: jsonTree(key, step, DATA, fieldsWith(aliases)),
    planningMs: null,
    executionMs: null,
    raw: { format: 'json', text: json },
    highlights: [],
    truncated: false,
  };
}
