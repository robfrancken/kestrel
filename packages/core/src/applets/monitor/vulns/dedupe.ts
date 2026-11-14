import { MonitorVulnIdSchema, MONITOR_ALIASES_MAX } from '@suite/contracts';

import type { Match } from './match';
import type { OsvRecord } from './osv/schema';

// Monitor applet design §4.6 step 8: records that share an id are one vulnerability. A record's ids are its own, its
// aliases, and its upstream when that is a single id (a distro's record of one CVE, `UBUNTU-CVE-2024-2511` of
// `CVE-2024-2511`); a notice with many upstream CVEs (a USN) would merge unrelated ones, so its upstream doesn't count.
// The vulnerability's primary id is its CVE id when it has one, else its first OSV id.

export interface Vulnerability {
  primaryId: string;
  aliases: string[];
  /** Its records that named the package: the primary id's own first, then those with a summary. */
  matches: Match[];
}

const validId = (id: string): boolean => MonitorVulnIdSchema.safeParse(id).success;

/** A record's ids, by which it joins others. */
export function idsOf(record: OsvRecord): string[] {
  const upstream = record.upstream?.length === 1 ? record.upstream : [];
  return [record.id, ...(record.aliases ?? []), ...upstream].filter(validId);
}

const isCve = (id: string): boolean => /^CVE-\d{4}-\d{4,}$/.test(id);

/** The vulnerabilities among one package's matches, each its records joined by any shared id. */
export function groupMatches(matches: readonly Match[]): Vulnerability[] {
  // Union-find over ids: each match joins the sets of all its ids.
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    for (let at = id; at !== root;) {
      const next = parent.get(at)!;
      parent.set(at, root);
      at = next;
    }
    return root;
  };
  for (const match of matches) {
    const ids = idsOf(match.record);
    for (const id of ids) if (!parent.has(id)) parent.set(id, id);
    for (const id of ids.slice(1)) parent.set(find(id), find(ids[0]!));
  }
  const groups = new Map<string, { ids: Set<string>; matches: Match[] }>();
  for (const match of matches) {
    const root = find(match.record.id);
    const group = groups.get(root) ?? { ids: new Set<string>(), matches: [] };
    for (const id of idsOf(match.record)) group.ids.add(id);
    group.matches.push(match);
    groups.set(root, group);
  }
  return [...groups.values()].map(({ ids, matches: grouped }) => {
    const sorted = [...ids].sort();
    const primaryId = sorted.find(isCve) ?? grouped.map((m) => m.record.id).sort()[0]!;
    // The primary id's own record first, then those with a summary: the finding's text comes from the first.
    const rank = (m: Match): number => (m.record.id === primaryId ? 0 : m.record.summary ? 1 : 2);
    return {
      primaryId,
      aliases: sorted.filter((id) => id !== primaryId).slice(0, MONITOR_ALIASES_MAX),
      matches: [...grouped].sort((a, b) => rank(a) - rank(b)),
    };
  });
}
