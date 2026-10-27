import type { SiteParity } from '@suite/contracts';

// The parity view's reading of a comparison (local sites Phase 3 plan §3.5, the #360 review's notes for PR 17). Only key
// names and whether each is set ever reach it: no value is on screen because none is in the answer.

/** Extensions are compared only when both PHPs are known: an empty list then is "the same", never otherwise. */
export function extensionsState(parity: SiteParity): 'notCompared' | 'same' | 'differ' {
  if (parity.php.local === null || parity.php.server === null) return 'notCompared';
  return parity.extensions.length === 0 ? 'same' : 'differ';
}

/** A key set on one side and missing or empty on the other; a side that wasn't read differs from nothing. */
export const keyChanged = (row: SiteParity['env'][number]): boolean =>
  row.server !== 'unknown' && row.local !== row.server;
