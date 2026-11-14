import type { FoundVuln } from './findings';

// Monitor applet design §4.6 step 10: each scan's findings against the last scan's. A finding still there keeps its
// first sighting; a new one (or one fixed before that came back) is new; one gone is fixed on the scan's date and kept
// 90 days, so "fixed on <date>" can show. The rules (§4.11) get the new ones.

export const FIXED_KEPT_MS = 90 * 86_400_000;

export interface StoredFinding {
  found: FoundVuln;
  status: 'open' | 'fixed';
  firstSeenAt: number;
  fixedAt: number | null;
}

export interface FindingsDiff {
  findings: StoredFinding[];
  /** The findings this scan found that the last one didn't. */
  added: FoundVuln[];
  fixedFindings: number;
}

export function diffFindings(
  previous: readonly StoredFinding[],
  current: readonly FoundVuln[],
  now: number,
): FindingsDiff {
  const before = new Map(previous.map((stored) => [stored.found.findingId, stored]));
  const seen = new Set<string>();
  const findings: StoredFinding[] = [];
  const added: FoundVuln[] = [];
  for (const found of current) {
    if (seen.has(found.findingId)) continue;
    seen.add(found.findingId);
    const last = before.get(found.findingId);
    if (last === undefined || last.status === 'fixed') added.push(found);
    findings.push({ found, status: 'open', firstSeenAt: last?.firstSeenAt ?? now, fixedAt: null });
  }
  let fixedFindings = 0;
  for (const last of previous) {
    if (seen.has(last.found.findingId)) continue;
    if (last.status === 'open') {
      fixedFindings += 1;
      findings.push({ ...last, status: 'fixed', fixedAt: now });
    } else if (last.fixedAt !== null && last.fixedAt > now - FIXED_KEPT_MS) findings.push(last);
  }
  return { findings, added, fixedFindings };
}
