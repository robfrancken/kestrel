import type { NodeRuntime, PhpRuntime, RuntimeWrapper, SiteProblem } from '@suite/contracts';

// Local sites design §6.1: the runtime a site gets. PHP is matched on major.minor against a Composer constraint
// (`composer.json`'s `require.php`), Node against a semver range (`.nvmrc`, `.node-version`, `engines.node`); the
// highest usable runtime that satisfies wins, and a wrapper never does. A constraint that can't be read is no
// constraint, so a typo never stops a site.

/** A version string as [major, minor, patch]; a missing or non-numeric part is 0 (`v20.11.0`, `8.4.0-dev`). */
export function versionParts(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version
    .replace(/^v/i, '')
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor, patch];
}

const PART = 1000;
const idOf = ([major, minor, patch]: readonly number[]) =>
  ((major ?? 0) * PART + Math.min(minor ?? 0, PART - 1)) * PART + Math.min(patch ?? 0, PART - 1);

/** Negative when `a` is older than `b`, by major, minor and patch. */
export const compareVersions = (a: string, b: string): number =>
  idOf(versionParts(a)) - idOf(versionParts(b));

/** Versions from `lo` (inclusive) to `hi` (exclusive), as ids. */
interface Interval {
  lo: number;
  hi: number;
}

/** Where the two languages differ. */
interface Dialect {
  /** Composer pads a partial version in a comparison (`>8.2` is `>8.2.0`); semver reads it as a range (`>=8.3.0`). */
  padded: boolean;
  /** The part `~` may raise, given how many parts it has: Composer's `~8.2` is `<9.0`, semver's `~20.11` `<20.12`. */
  tilde: (parts: number) => number;
}

const COMPOSER: Dialect = { padded: true, tilde: (parts) => Math.max(parts - 2, 0) };
const SEMVER: Dialect = { padded: false, tilde: (parts) => (parts >= 2 ? 1 : 0) };

/** One version in a constraint: up to three parts, a wildcard ends it; extra parts and stability flags are ignored. */
const VERSION =
  /^v?(\d+|[*xX])(?:\.(\d+|[*xX]))?(?:\.(\d+|[*xX]))?(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?(?:@[A-Za-z]+)?$/;
const COMPARATOR = /^(>=|<=|!=|==|>|<|=|\^|~)?(.+)$/;

/** The numeric parts before the first wildcard (`8.2.*` → [8, 2]), or null when `text` is no version. */
function partsOf(text: string): number[] | null {
  const match = VERSION.exec(text);
  if (!match) return null;
  const parts: number[] = [];
  for (const part of match.slice(1, 4)) {
    if (part === undefined || !/^\d+$/.test(part)) break;
    parts.push(Number(part));
  }
  return parts;
}

/** The first version past `parts` with part `index` raised (`[8, 2]` at 0 → 9.0.0); unbounded without parts. */
const raised = (parts: number[], index: number) =>
  parts.length === 0 ? Infinity : idOf([...parts.slice(0, index), (parts[index] ?? 0) + 1, 0, 0].slice(0, 3));

/** What one comparator allows. `!=` allows everything here: excluding one version never matters on major.minor. */
function comparator(op: string, parts: number[], dialect: Dialect): Interval {
  const lo = idOf(parts);
  const end = raised(parts, parts.length - 1); // the end of the x-range `parts` names
  switch (op) {
    case '>=':
      return { lo, hi: Infinity };
    case '>':
      return { lo: dialect.padded ? lo + 1 : end, hi: Infinity };
    case '<':
      return { lo: -Infinity, hi: lo };
    case '<=':
      return { lo: -Infinity, hi: dialect.padded ? lo + 1 : end };
    case '^': {
      const first = parts.findIndex((part) => part !== 0);
      return { lo, hi: raised(parts, first === -1 ? parts.length - 1 : first) };
    }
    case '~':
      return { lo, hi: raised(parts, dialect.tilde(parts.length)) };
    case '!=':
      return { lo: -Infinity, hi: Infinity };
    default:
      return { lo, hi: end };
  }
}

/** One `||` branch: comparators separated by spaces or commas, or a hyphen range `8.1 - 8.3`; all must hold. */
function branch(text: string, dialect: Dialect): Interval | null {
  const tokens = text
    .replace(/(>=|<=|!=|==|>|<|=|\^|~)\s+/g, '$1')
    .split(/[\s,]+/)
    .filter(Boolean);
  const intervals: Interval[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i + 1] === '-') {
      const [from, to] = [partsOf(tokens[i] ?? ''), partsOf(tokens[i + 2] ?? '')];
      if (from === null || to === null) return null;
      intervals.push({ lo: idOf(from), hi: to.length === 3 ? idOf(to) + 1 : raised(to, to.length - 1) });
      i += 2;
      continue;
    }
    const [, op = '', version = ''] = COMPARATOR.exec(tokens[i] ?? '') ?? [];
    const parts = partsOf(version);
    if (parts === null) return null;
    intervals.push(comparator(op, parts, dialect));
  }
  if (intervals.length === 0) return null;
  return {
    lo: Math.max(...intervals.map((interval) => interval.lo)),
    hi: Math.min(...intervals.map((interval) => interval.hi)),
  };
}

/** The constraint as the intervals it allows, or null when it is empty or can't be read. */
function parse(text: string | null, dialect: Dialect): Interval[] | null {
  if (text === null || text.trim() === '') return null;
  const branches = text.split(/\|\|?/).map((part) => branch(part, dialect));
  return branches.every((interval) => interval !== null) ? branches : null;
}

/** `.nvmrc` may carry `#` comments; its first remaining line is the version. */
const nodeText = (text: string | null) =>
  text
    ?.split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .find(Boolean) ?? null;

const composerConstraint = (text: string | null) => parse(text, COMPOSER);
const nodeConstraint = (text: string | null) => parse(nodeText(text), SEMVER);

/** A PHP runtime counts for its whole minor version: 8.2.15 satisfies whatever some 8.2 release satisfies. */
const phpSpan = (version: string): Interval => {
  const [major, minor] = versionParts(version);
  return { lo: idOf([major, minor, 0]), hi: idOf([major, minor + 1, 0]) };
};
const nodeSpan = (version: string): Interval => {
  const id = idOf(versionParts(version));
  return { lo: id, hi: id + 1 };
};

const overlaps = (span: Interval, intervals: Interval[]) =>
  intervals.some((interval) => span.lo < interval.hi && interval.lo < span.hi);

/** How far `span` is from what the constraint allows. */
const distance = (span: Interval, intervals: Interval[]) =>
  Math.min(
    ...intervals.map((interval) =>
      span.hi <= interval.lo
        ? interval.lo - span.hi + 1
        : span.lo >= interval.hi
          ? span.lo - interval.hi + 1
          : 0,
    ),
  );

/** Whether a PHP_VERSION satisfies a Composer constraint; anything does when there is none or it can't be read. */
export function phpSatisfies(version: string, constraint: string | null): boolean {
  const intervals = composerConstraint(constraint);
  return intervals === null || overlaps(phpSpan(version), intervals);
}

/** Whether a Node version satisfies a range or `.nvmrc`; anything does for `lts/*`, an alias or none. */
export function nodeSatisfies(version: string, constraint: string | null): boolean {
  const intervals = nodeConstraint(constraint);
  return intervals === null || overlaps(nodeSpan(version), intervals);
}

export type RuntimeProblem = Extract<
  SiteProblem,
  'phpNotFound' | 'phpMismatch' | 'phpWrapper' | 'nodeNotFound'
>;

/**
 * The runtime a site gets. `closest` is set only when no usable runtime satisfies the constraint: it is the usable one
 * nearest to it (the newer on a tie).
 */
export interface RuntimePick<R> {
  runtime: R | null;
  problem: RuntimeProblem | null;
  closest: R | null;
}

interface Runtime {
  version: string;
  wrapper: RuntimeWrapper | null;
  usable: boolean;
}

/** The newest usable runtime the constraint allows, else the usable one nearest to it. */
function choose<R extends Runtime>(
  runtimes: readonly R[],
  intervals: Interval[] | null,
  span: (version: string) => Interval,
): { match: R | null; closest: R | null } {
  const usable = runtimes
    .filter((runtime) => runtime.usable && runtime.wrapper === null)
    .sort((a, b) => compareVersions(b.version, a.version));
  if (intervals === null) return { match: usable[0] ?? null, closest: null };
  const match = usable.find((runtime) => overlaps(span(runtime.version), intervals)) ?? null;
  if (match !== null) return { match, closest: null };
  let closest: R | null = null;
  let nearest = Infinity;
  for (const runtime of usable) {
    const away = distance(span(runtime.version), intervals);
    if (away < nearest) [closest, nearest] = [runtime, away];
  }
  return { match: null, closest };
}

/**
 * The PHPs {brand} downloaded and verified (`managed`) first, then the rest, each in its order (hunt 7): the pickers
 * list them so, and a tie between versions goes to them.
 */
export const managedFirst = <R extends { source: string }>(runtimes: readonly R[]): R[] => [
  ...runtimes.filter((runtime) => runtime.source === 'managed'),
  ...runtimes.filter((runtime) => runtime.source !== 'managed'),
];

/**
 * The PHP for a constraint (`require.php`, or null). None satisfies → `phpMismatch` with the closest offered; no usable
 * PHP → `phpNotFound`, or `phpWrapper` when the machine only has wrappers (Lerd, Sail, a container). A tie goes to a
 * managed PHP.
 */
export function pickPhp(runtimes: readonly PhpRuntime[], constraint: string | null): RuntimePick<PhpRuntime> {
  const { match, closest } = choose(managedFirst(runtimes), composerConstraint(constraint), phpSpan);
  if (match !== null) return { runtime: match, problem: null, closest: null };
  if (closest !== null) return { runtime: null, problem: 'phpMismatch', closest };
  const problem = runtimes.some((runtime) => runtime.wrapper !== null) ? 'phpWrapper' : 'phpNotFound';
  return { runtime: null, problem, closest: null };
}

/**
 * The Node for a range or `.nvmrc` (or null). Phase 1 has no per-site Node choice, so when none satisfies the closest
 * runs anyway, with `closest` set to say so; no usable Node → `nodeNotFound`.
 */
export function pickNode(
  runtimes: readonly NodeRuntime[],
  constraint: string | null,
): RuntimePick<NodeRuntime> {
  const { match, closest } = choose(runtimes, nodeConstraint(constraint), nodeSpan);
  if (match !== null) return { runtime: match, problem: null, closest: null };
  if (closest !== null) return { runtime: closest, problem: null, closest };
  return { runtime: null, problem: 'nodeNotFound', closest: null };
}
