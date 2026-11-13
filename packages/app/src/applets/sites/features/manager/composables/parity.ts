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

/** One difference (UI design pass v2, board OutCompare): what differs, its value here and there, and how serious. */
export interface ParityDiff {
  id: string;
  kind: 'php' | 'extension' | 'env';
  name: string;
  here: string | null;
  there: string | null;
  severity: 'warning' | 'danger';
}

/**
 * A comparison as what differs and what matches. PHP a major version apart, an extension the server lacks and a key
 * set here but missing or empty there are serious (red); the rest amber. What matches is named: PHP's version, then the
 * keys that agree.
 */
export function parityRows(parity: SiteParity): { differ: ParityDiff[]; match: string[] } {
  const differ: ParityDiff[] = [];
  const match: string[] = [];
  const { php } = parity;
  if (php.match === 'same') match.push(`PHP ${php.local ?? ''}`.trim());
  else if (php.match !== 'unknown')
    differ.push({
      id: 'php',
      kind: 'php',
      name: 'PHP',
      here: php.local,
      there: php.server,
      severity: php.match === 'major' ? 'danger' : 'warning',
    });
  for (const extension of parity.extensions)
    differ.push({
      id: `extension.${extension.name}`,
      kind: 'extension',
      name: extension.name,
      here: extension.local ? 'yes' : 'missing',
      there: extension.server ? 'yes' : 'missing',
      severity: extension.server ? 'warning' : 'danger',
    });
  for (const row of parity.env) {
    if (!keyChanged(row)) {
      if (row.server !== 'unknown') match.push(row.key);
      continue;
    }
    differ.push({
      id: `env.${row.key}`,
      kind: 'env',
      name: row.key,
      here: row.local,
      there: row.server,
      severity: row.local === 'set' && row.server !== 'set' ? 'danger' : 'warning',
    });
  }
  return { differ, match };
}
