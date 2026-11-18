import { CVSS4_LOOKUP, CVSS4_MAX_COMPOSED, CVSS4_MAX_SEVERITY } from './cvss4-data';

// CVSS base scores (monitor applet design §4.6 step 7, MON-22): an OSV record carries a vector, never a score, so the
// core computes it with FIRST's formulas. 3.0 and 3.1 follow the specification's equations (3.1's Roundup works in
// integers so 4.0000001 stays 4.0); 4.0 follows FIRST's reference calculator, MacroVector by MacroVector. A vector is
// text from outside: each metric must be known, appear once and hold one of its values, or the vector is refused
// (null). The work is linear in the vector's length, which is capped.

export type CvssVersion = '3.0' | '3.1' | '4.0';

export interface CvssScore {
  version: CvssVersion;
  score: number;
}

/** No vector is longer: 4.0's every metric, environmental ones included, fits in well under it. */
const MAX_VECTOR = 256;

/** The metrics of a vector, each once, every value checked; null when anything is off. */
function metricsOf(
  vector: string,
  prefix: string,
  allowed: Readonly<Record<string, readonly string[]>>,
): Map<string, string> | null {
  if (vector.length > MAX_VECTOR || !vector.startsWith(`${prefix}/`)) return null;
  const metrics = new Map<string, string>();
  for (const part of vector.slice(prefix.length + 1).split('/')) {
    const [key = '', value = '', extra] = part.split(':');
    if (
      extra !== undefined ||
      metrics.has(key) ||
      !Object.hasOwn(allowed, key) ||
      !allowed[key]!.includes(value)
    )
      return null;
    metrics.set(key, value);
  }
  return metrics;
}

// ── 3.0 and 3.1 ─────────────────────────────────────────────────────────────────────────────────────────────────────

const V3_BASE = {
  AV: ['N', 'A', 'L', 'P'],
  AC: ['L', 'H'],
  PR: ['N', 'L', 'H'],
  UI: ['N', 'R'],
  S: ['U', 'C'],
  C: ['H', 'L', 'N'],
  I: ['H', 'L', 'N'],
  A: ['H', 'L', 'N'],
} as const;

/** Temporal and environmental metrics are allowed in a vector, and don't change its base score. */
const V3_OTHER = {
  E: ['X', 'U', 'P', 'F', 'H'],
  RL: ['X', 'O', 'T', 'W', 'U'],
  RC: ['X', 'U', 'R', 'C'],
  CR: ['X', 'L', 'M', 'H'],
  IR: ['X', 'L', 'M', 'H'],
  AR: ['X', 'L', 'M', 'H'],
  MAV: ['X', 'N', 'A', 'L', 'P'],
  MAC: ['X', 'L', 'H'],
  MPR: ['X', 'N', 'L', 'H'],
  MUI: ['X', 'N', 'R'],
  MS: ['X', 'U', 'C'],
  MC: ['X', 'N', 'L', 'H'],
  MI: ['X', 'N', 'L', 'H'],
  MA: ['X', 'N', 'L', 'H'],
} as const;

const V3_WEIGHTS = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
} as const;

/** 3.1's Roundup (appendix A): the smallest one-decimal number at or above `x`, in integers. */
function roundUp31(x: number): number {
  const scaled = Math.round(x * 100_000);
  return scaled % 10_000 === 0 ? scaled / 100_000 : (Math.floor(scaled / 10_000) + 1) / 10;
}

const roundUp30 = (x: number): number => Math.ceil(x * 10) / 10;

function cvss3(vector: string, version: '3.0' | '3.1'): CvssScore | null {
  const metrics = metricsOf(vector, `CVSS:${version}`, { ...V3_BASE, ...V3_OTHER });
  if (!metrics || Object.keys(V3_BASE).some((key) => !metrics.has(key))) return null;
  const get = <K extends keyof typeof V3_BASE>(key: K) => metrics.get(key) as (typeof V3_BASE)[K][number];
  const changed = get('S') === 'C';
  const pr = { N: 0.85, L: changed ? 0.68 : 0.62, H: changed ? 0.5 : 0.27 }[get('PR')];
  const iss =
    1 - (1 - V3_WEIGHTS.CIA[get('C')]) * (1 - V3_WEIGHTS.CIA[get('I')]) * (1 - V3_WEIGHTS.CIA[get('A')]);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  const exploitability =
    8.22 * V3_WEIGHTS.AV[get('AV')] * V3_WEIGHTS.AC[get('AC')] * pr * V3_WEIGHTS.UI[get('UI')];
  const roundUp = version === '3.1' ? roundUp31 : roundUp30;
  const score = impact <= 0 ? 0 : roundUp(Math.min((changed ? 1.08 : 1) * (impact + exploitability), 10));
  return { version, score };
}

// ── 4.0 ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const V4_BASE = {
  AV: ['N', 'A', 'L', 'P'],
  AC: ['L', 'H'],
  AT: ['N', 'P'],
  PR: ['N', 'L', 'H'],
  UI: ['N', 'P', 'A'],
  VC: ['H', 'L', 'N'],
  VI: ['H', 'L', 'N'],
  VA: ['H', 'L', 'N'],
  SC: ['H', 'L', 'N'],
  SI: ['H', 'L', 'N'],
  SA: ['H', 'L', 'N'],
} as const;

/** Threat, environmental and supplemental metrics: E and the environmental ones count, supplemental ones don't. */
const V4_OTHER = {
  E: ['X', 'A', 'P', 'U'],
  CR: ['X', 'H', 'M', 'L'],
  IR: ['X', 'H', 'M', 'L'],
  AR: ['X', 'H', 'M', 'L'],
  MAV: ['X', 'N', 'A', 'L', 'P'],
  MAC: ['X', 'L', 'H'],
  MAT: ['X', 'N', 'P'],
  MPR: ['X', 'N', 'L', 'H'],
  MUI: ['X', 'N', 'P', 'A'],
  MVC: ['X', 'H', 'L', 'N'],
  MVI: ['X', 'H', 'L', 'N'],
  MVA: ['X', 'H', 'L', 'N'],
  MSC: ['X', 'H', 'L', 'N'],
  MSI: ['X', 'S', 'H', 'L', 'N'],
  MSA: ['X', 'S', 'H', 'L', 'N'],
  S: ['X', 'N', 'P'],
  AU: ['X', 'N', 'Y'],
  R: ['X', 'A', 'U', 'I'],
  V: ['X', 'D', 'C'],
  RE: ['X', 'L', 'M', 'H'],
  U: ['X', 'Clear', 'Green', 'Amber', 'Red'],
} as const;

/** Each value's distance from the metric's most severe one, in tenths (the reference calculator's `*_levels`). */
const V4_LEVELS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  AV: { N: 0, A: 0.1, L: 0.2, P: 0.3 },
  PR: { N: 0, L: 0.1, H: 0.2 },
  UI: { N: 0, P: 0.1, A: 0.2 },
  AC: { L: 0, H: 0.1 },
  AT: { N: 0, P: 0.1 },
  VC: { H: 0, L: 0.1, N: 0.2 },
  VI: { H: 0, L: 0.1, N: 0.2 },
  VA: { H: 0, L: 0.1, N: 0.2 },
  SC: { H: 0.1, L: 0.2, N: 0.3 },
  SI: { S: 0, H: 0.1, L: 0.2, N: 0.3 },
  SA: { S: 0, H: 0.1, L: 0.2, N: 0.3 },
  CR: { H: 0, M: 0.1, L: 0.2 },
  IR: { H: 0, M: 0.1, L: 0.2 },
  AR: { H: 0, M: 0.1, L: 0.2 },
};

/** The value a metric takes in scoring: E and the requirements default to their worst; a modified metric wins. */
function effective(metrics: ReadonlyMap<string, string>, metric: string): string {
  const selected = metrics.get(metric) ?? 'X';
  if (metric === 'E' && selected === 'X') return 'A';
  if ((metric === 'CR' || metric === 'IR' || metric === 'AR') && selected === 'X') return 'H';
  const modified = metrics.get(`M${metric}`);
  return modified !== undefined && modified !== 'X' ? modified : selected;
}

/** The six EQ levels (the reference calculator's macroVector). */
function macroVector(m: (metric: string) => string): number[] {
  const av = m('AV');
  const pr = m('PR');
  const ui = m('UI');
  const eq1 =
    av === 'N' && pr === 'N' && ui === 'N'
      ? 0
      : (av === 'N' || pr === 'N' || ui === 'N') && av !== 'P'
        ? 1
        : 2;
  const eq2 = m('AC') === 'L' && m('AT') === 'N' ? 0 : 1;
  const vc = m('VC');
  const vi = m('VI');
  const va = m('VA');
  const eq3 = vc === 'H' && vi === 'H' ? 0 : vc === 'H' || vi === 'H' || va === 'H' ? 1 : 2;
  const eq4 =
    m('MSI') === 'S' || m('MSA') === 'S' ? 0 : m('SC') === 'H' || m('SI') === 'H' || m('SA') === 'H' ? 1 : 2;
  const eq5 = { A: 0, P: 1, U: 2 }[m('E')] ?? 0;
  const eq6 =
    (m('CR') === 'H' && vc === 'H') || (m('IR') === 'H' && vi === 'H') || (m('AR') === 'H' && va === 'H')
      ? 0
      : 1;
  return [eq1, eq2, eq3, eq4, eq5, eq6];
}

/** A metric's value in a composed max vector (`AV:N/PR:N/…/`). */
const valueIn = (composed: string, metric: string): string =>
  new RegExp(`(?:^|/)${metric}:([A-Z])/`).exec(composed)?.[1] ?? '';

/** Float error in the mean, never a real difference: every exact value has few decimals. */
const EPSILON = 1e-6;

const lookup = (eqs: readonly number[]): number => CVSS4_LOOKUP.get(eqs.join('')) ?? Number.NaN;

function cvss4(vector: string): CvssScore | null {
  const metrics = metricsOf(vector, 'CVSS:4.0', { ...V4_BASE, ...V4_OTHER });
  if (!metrics || Object.keys(V4_BASE).some((key) => !metrics.has(key))) return null;
  const m = (metric: string): string => effective(metrics, metric);
  if (['VC', 'VI', 'VA', 'SC', 'SI', 'SA'].every((metric) => m(metric) === 'N'))
    return { version: '4.0', score: 0 };

  const eqs = macroVector(m);
  const [eq1 = 0, eq2 = 0, eq3 = 0, eq4 = 0, eq5 = 0, eq6 = 0] = eqs;
  const value = lookup(eqs);
  const lower = (index: number) => eqs.map((level, i) => (i === index ? level + 1 : level));

  // The next lower MacroVector of each EQ; EQ3 and EQ6 move together, and from 00 either way, the higher score.
  const higher = (left: number, right: number): number => (left > right ? left : right);
  const scoreEq3eq6 =
    eq3 === 0 && eq6 === 0
      ? higher(lookup(lower(5)), lookup(lower(2)))
      : lookup(
          eq3 === 1 && eq6 === 0 ? lower(5) : eq3 <= 1 ? lower(2) : [eq1, eq2, eq3 + 1, eq4, eq5, eq6 + 1],
        );
  const nextLower = [lookup(lower(0)), lookup(lower(1)), scoreEq3eq6, lookup(lower(3)), lookup(lower(4))];

  // The first composed max vector the vector is no more severe than in any metric, and its distances from it.
  const maxes = CVSS4_MAX_COMPOSED;
  const composed: string[] = [];
  for (const a of maxes.eq1[eq1] ?? [])
    for (const b of maxes.eq2[eq2] ?? [])
      for (const c of maxes.eq3[eq3]?.[eq6] ?? [])
        for (const d of maxes.eq4[eq4] ?? [])
          for (const e of maxes.eq5[eq5] ?? []) composed.push(a + b + c + d + e);
  const distanceOf = (max: string, metric: string): number =>
    (V4_LEVELS[metric]?.[m(metric)] ?? 0) - (V4_LEVELS[metric]?.[valueIn(max, metric)] ?? 0);
  let distance: Record<string, number> = {};
  for (const max of composed) {
    distance = Object.fromEntries(Object.keys(V4_LEVELS).map((metric) => [metric, distanceOf(max, metric)]));
    if (Object.values(distance).every((d) => d >= 0)) break;
  }
  const d = (metric: string): number => distance[metric] ?? 0;
  const current = [
    d('AV') + d('PR') + d('UI'),
    d('AC') + d('AT'),
    d('VC') + d('VI') + d('VA') + d('CR') + d('IR') + d('AR'),
    d('SC') + d('SI') + d('SA'),
    0,
  ];
  const depth = [
    CVSS4_MAX_SEVERITY.eq1[eq1] ?? Number.NaN,
    CVSS4_MAX_SEVERITY.eq2[eq2] ?? Number.NaN,
    CVSS4_MAX_SEVERITY.eq3eq6[eq3]?.[eq6] ?? Number.NaN,
    CVSS4_MAX_SEVERITY.eq4[eq4] ?? Number.NaN,
    1,
  ].map((levels) => levels * 0.1);

  // The mean, over the EQs that have a lower MacroVector, of the scoring distance times the proportion travelled.
  let sum = 0;
  let existing = 0;
  nextLower.forEach((score, i) => {
    const available = value - score;
    if (Number.isNaN(available)) return;
    existing += 1;
    sum += i === 4 ? 0 : available * (current[i]! / depth[i]!);
  });
  const score = Math.min(10, Math.max(0, value - (existing === 0 ? 0 : sum / existing)));
  // Half up on the exact value: 5.65 arrives as 5.6499999999999995, so an epsilon far below a tenth goes first.
  return { version: '4.0', score: Math.round((score + EPSILON) * 10) / 10 };
}

/** The base score of a CVSS 3.0, 3.1 or 4.0 vector; null for any other text. */
export function cvssScore(vector: string): CvssScore | null {
  if (vector.startsWith('CVSS:4.0/')) return cvss4(vector);
  if (vector.startsWith('CVSS:3.1/')) return cvss3(vector, '3.1');
  if (vector.startsWith('CVSS:3.0/')) return cvss3(vector, '3.0');
  return null;
}

/** The qualitative rating of a score (CVSS 3.1 §5, 4.0 §6): 0 is none. */
export function cvssBand(score: number): 'critical' | 'high' | 'medium' | 'low' | 'none' {
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'medium';
  return score > 0 ? 'low' : 'none';
}
