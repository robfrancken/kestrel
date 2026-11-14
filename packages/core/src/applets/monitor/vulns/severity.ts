import type { MonitorScope, MonitorScoreSource, MonitorVulnSeverity } from '@suite/contracts';

import { cvssBand, cvssScore } from '../versions/cvss';
import type { Match } from './match';
import { debianUrgency, githubSeverity, type OsvRecord, type OsvSeverity } from './osv/schema';

// Monitor applet design §4.6 step 7: a vulnerability's severity, from the first source that applies.
//   1. For an OS package, the distro's own rating (Ubuntu's priority, Debian's urgency): it knows what its backports
//      fixed.
//   2. A CVSS 4.0 vector, then a 3.x one, computed in the core (versions/cvss.ts).
//   3. GitHub's rating in a GHSA record (moderate is medium).
//   4. The same from an alias record already fetched.
//   5. Else unknown: shown, never alerted.
// The score is the best CVSS base score found, whatever gave the severity, so "Ubuntu: medium · CVSS 9.8" can show.

export interface Rating {
  severity: MonitorVulnSeverity;
  score: number | null;
  scoreSource: MonitorScoreSource | null;
}

const DISTRO: Readonly<Record<string, MonitorVulnSeverity>> = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
  negligible: 'low',
  unimportant: 'low',
};

const GITHUB: Readonly<Record<string, MonitorVulnSeverity>> = {
  CRITICAL: 'critical',
  HIGH: 'high',
  MODERATE: 'medium',
  LOW: 'low',
};

const BANDS: Readonly<Record<ReturnType<typeof cvssBand>, MonitorVulnSeverity>> = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
  none: 'low',
};

/** The distro's rating of the package: Ubuntu's priority in the record or the entry, Debian's urgency. */
function distroRating(match: Match): MonitorVulnSeverity | null {
  const ubuntu = [...(match.affected.severity ?? []), ...(match.record.severity ?? [])].find(
    (entry) => entry.type === 'Ubuntu',
  );
  const rating = ubuntu?.score ?? debianUrgency(match.affected);
  const key = rating?.toLowerCase();
  // Own keys only: OSV's text can name a prototype's property (`constructor`).
  return key === undefined || !Object.hasOwn(DISTRO, key) ? null : (DISTRO[key] ?? null);
}

/** The best CVSS score among the vectors of `records`: 4.0 first, then 3.x. */
function cvssOf(severities: readonly OsvSeverity[]): { score: number; source: 'cvss4' | 'cvss3' } | null {
  for (const [type, source] of [
    ['CVSS_V4', 'cvss4'],
    ['CVSS_V3', 'cvss3'],
  ] as const) {
    const scores = severities
      .filter((entry) => entry.type === type)
      .flatMap((entry) => {
        const computed = cvssScore(entry.score);
        return computed === null ? [] : [computed.score];
      });
    if (scores.length > 0) return { score: Math.max(...scores), source };
  }
  return null;
}

const severitiesOf = (records: readonly OsvRecord[], matches: readonly Match[]): OsvSeverity[] => [
  ...matches.flatMap((match) => match.affected.severity ?? []),
  ...records.flatMap((record) => record.severity ?? []),
];

/** Steps 2 and 3 over some records; null when none rates it. */
function rated(
  records: readonly OsvRecord[],
  matches: readonly Match[],
): { severity: MonitorVulnSeverity; source: MonitorScoreSource; score: number | null } | null {
  const cvss = cvssOf(severitiesOf(records, matches));
  if (cvss) return { severity: BANDS[cvssBand(cvss.score)], source: cvss.source, score: cvss.score };
  const github = records
    .map(githubSeverity)
    .find((rating) => rating !== null && Object.hasOwn(GITHUB, rating));
  return github ? { severity: GITHUB[github]!, source: 'ghsa', score: null } : null;
}

/**
 * The rating of one vulnerability for one package: `matches` are its records that named the package, `aliases` the
 * group's other records already fetched.
 */
export function rate(scope: MonitorScope, matches: readonly Match[], aliases: readonly OsvRecord[]): Rating {
  const own = matches.map((match) => match.record);
  const all = [...own, ...aliases];
  const score = cvssOf(severitiesOf(all, matches))?.score ?? null;
  if (scope === 'os') {
    const distro = matches.map(distroRating).find((rating) => rating !== null);
    if (distro) return { severity: distro, score, scoreSource: 'distro' };
  }
  const found = rated(own, matches) ?? rated(aliases, []);
  return found === null
    ? { severity: 'unknown', score, scoreSource: null }
    : { severity: found.severity, score: found.score ?? score, scoreSource: found.source };
}
