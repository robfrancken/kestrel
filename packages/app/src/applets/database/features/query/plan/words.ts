import type { ExplainNode } from '@suite/contracts';

import { relationName } from './model';

// What a plan step does, in words (UI-15, board NebPlan): "Read every row of public.orders, keep status = 'paid'",
// "Join on c.id = o.customer_id", "Sort by ordered_at DESC". Read from the contract's fields (the table, whether the
// step reads all of it, the engine's condition in `detail` or `extra`) and the node name's common words, so it works
// for every engine; a step it can't place keeps the engine's own name. The tree shows these; the details panel and
// the Text view keep the engine's names and numbers.

/** A `query.plan.step.*` key and its params. */
export interface StepWords {
  key: string;
  params: Record<string, string>;
}

const MAX_CONDITION = 80;

/** "Filter: (status = 'paid'::text)" → "status = 'paid'": no label, no outer brackets, no casts, at most 80 characters. */
function clean(text: string): string {
  let out = text.trim().replace(/^[A-Z][A-Za-z ]*:\s*/, '');
  if (out.startsWith('(') && out.endsWith(')')) out = out.slice(1, -1);
  out = out.replace(/::[a-z_ ]+(?:\[\])?/gi, '').trim();
  return out.length > MAX_CONDITION ? `${out.slice(0, MAX_CONDITION - 1)}…` : out;
}

/** The step's condition: the first of `keys` in its extra properties, else its detail when `fits` takes it. */
function condition(
  node: ExplainNode,
  keys: readonly string[],
  fits: (detail: string) => boolean,
): string | null {
  for (const key of keys) {
    const value = node.extra[key];
    if (typeof value === 'string' && value.trim() !== '') return clean(value);
  }
  return node.detail && fits(node.detail) ? clean(node.detail) : null;
}

/** A step's key with its condition named: "Sort" → "Sort by …". */
const NAMED = {
  scanAll: 'scanAllKeep',
  lookup: 'lookupWhere',
  join: 'joinOn',
  sort: 'sortBy',
  group: 'groupBy',
} as const;

/** The step as `key`, or as its named form when it has a condition. */
function named(key: keyof typeof NAMED, cond: string | null, params: Record<string, string> = {}): StepWords {
  return cond ? { key: NAMED[key], params: { ...params, cond } } : { key, params };
}

const any = (): boolean => true;
const comparison = (detail: string): boolean => /[=<>]/.test(detail);

/** What the step does, as a key under `query.plan.step` and its params. */
export function stepWords(node: ExplainNode): StepWords {
  const type = node.type;
  const table = relationName(node.relation);
  if (/modify|^update|^insert|^delete/i.test(type))
    return table ? { key: 'writeIn', params: { table } } : { key: 'write', params: {} };
  if (table && node.fullScan) return named('scanAll', condition(node, ['Filter'], any), { table });
  if (table && /index|search|lookup|eq_ref|^ref$|const|range|bitmap/i.test(type))
    return named('lookup', condition(node, ['Index Cond', 'Recheck Cond'], comparison), { table });
  if (table) return { key: 'read', params: { table } };
  if (/join|nested|loop/i.test(type))
    return named('join', condition(node, ['Hash Cond', 'Merge Cond', 'Join Filter'], any));
  if (/sort|order by/i.test(type)) return named('sort', condition(node, ['Sort Key'], any));
  if (/aggregate|group/i.test(type)) return named('group', condition(node, ['Group Key'], any));
  if (/^hash$/i.test(type)) return { key: 'hash', params: {} };
  if (/limit/i.test(type)) return { key: 'limit', params: {} };
  if (/unique|distinct/i.test(type)) return { key: 'unique', params: {} };
  if (/append|union/i.test(type)) return { key: 'append', params: {} };
  if (/materiali[sz]e/i.test(type)) return { key: 'materialize', params: {} };
  if (/gather/i.test(type)) return { key: 'gather', params: {} };
  if (/query plan|^result$/i.test(type)) return { key: 'query', params: {} };
  return { key: 'other', params: { type } };
}
