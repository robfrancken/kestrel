import type { QueryParams } from '@suite/contracts';
import type { FoundParameter } from '@suite/sql-tools';

import { fromCellValue, type ParamDraft } from './values';

// Values that arrive with a tab (WP 5.13, plan §2.8): a history entry's, or a hand-off's bindings. They only prefill
// the values dialog; nothing runs until the user presses Run.

/** A history entry's values as drafts: a redacted one, or a preview of a long one, is left for the user to type. */
export function seedFromHistory(params: QueryParams): Record<string, ParamDraft> {
  const drafts: Record<string, ParamDraft> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === '[redacted]') continue;
    if (typeof value === 'object' && value !== null && value.$t === 'large') continue;
    drafts[key] = fromCellValue(value);
  }
  return drafts;
}

/**
 * A hand-off's positional bindings as drafts, when the SQL's parameters are exactly that many bare `?` (keys 1…n);
 * null otherwise, and the bindings stay unfilled.
 */
export function seedFromBindings(
  found: readonly FoundParameter[],
  bindings: readonly (string | number | boolean | null)[],
): Record<string, ParamDraft> | null {
  if (bindings.length === 0 || found.length !== bindings.length || found.some((p) => p.text !== '?'))
    return null;
  return Object.fromEntries(bindings.map((binding, i) => [String(i + 1), fromCellValue(binding)]));
}
