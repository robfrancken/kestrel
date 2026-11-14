import { compareDpkgVersions, isDpkgVersion } from './dpkg';
import { compareRpmVersions, isRpmVersion } from './rpm';

// Each OSV ecosystem's version order (monitor applet design §4.6 step 6: the first fixed version above the installed
// one; offline mode: whether a version falls in a range). dpkg for Debian and Ubuntu, rpm for AlmaLinux, Rocky
// Linux and Red Hat, SemVer for npm, crates.io and Go, PHP's version_compare on Composer's normalized form for Packagist, PEP 440
// for PyPI, and Gem::Version for RubyGems. Every version is text from outside (a server's lockfile, an OSV record), so
// each is checked and capped before it is compared, and every comparison is linear in the texts' lengths: a version an
// ecosystem wouldn't accept compares as nothing (null), never as a guess.

/** The longest version any ecosystem gets: longer text is refused unread. */
const MAX_LENGTH = 128;

export type Compare = (a: string, b: string) => number;

/** -1, 0 or 1 for two numbers given as digit strings, of any length. */
function compareDigits(a: string, b: string): number {
  const left = a.replace(/^0+(?=\d)/, '');
  const right = b.replace(/^0+(?=\d)/, '');
  if (left.length !== right.length) return left.length < right.length ? -1 : 1;
  return left === right ? 0 : left < right ? -1 : 1;
}

// ── SemVer (npm, crates.io, Go) ─────────────────────────────────────────────────────────────────────────────────────

const SEMVER =
  /^v?(\d{1,32})\.(\d{1,32})\.(\d{1,32})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

/** SemVer 2.0.0 §11: the core, then a pre-release below none, identifier by identifier; build metadata never counts. */
function compareSemver(a: RegExpExecArray, b: RegExpExecArray): number {
  for (const i of [1, 2, 3]) {
    const order = compareDigits(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  const [preA, preB] = [a[4], b[4]];
  if (preA === undefined || preB === undefined) return preA === preB ? 0 : preA === undefined ? 1 : -1;
  const left = preA.split('.');
  const right = preB.split('.');
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const [x, y] = [left[i]!, right[i]!];
    const [numX, numY] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    const order =
      numX && numY ? compareDigits(x, y) : numX !== numY ? (numX ? -1 : 1) : x === y ? 0 : x < y ? -1 : 1;
    if (order !== 0) return order;
  }
  return Math.sign(left.length - right.length);
}

// ── Packagist: Composer's normalized versions, compared as PHP's version_compare ───────────────────────────────────

const COMPOSER =
  /^v?(\d{1,32})(?:\.(\d{1,32}))?(?:\.(\d{1,32}))?(?:\.(\d{1,32}))?((?:[-.]?(?:dev|alpha|beta|a|b|rc|patch|pl|p)[-.]?\d{0,16})?)$/i;

/** version_compare's special forms; any other word sorts below `dev` (ext/standard/versioning.c). */
const SPECIAL: readonly [string, number][] = [
  ['dev', 0],
  ['alpha', 1],
  ['a', 1],
  ['beta', 2],
  ['b', 2],
  ['RC', 3],
  ['rc', 3],
  ['#', 4],
  ['pl', 5],
  ['p', 5],
];
const special = (form: string): number => SPECIAL.find(([name]) => form.startsWith(name))?.[1] ?? -1;

/** version_compare's canonical parts: separators become dots, and a dot goes between digits and letters. */
const phpParts = (version: string): string[] =>
  version
    .replace(/[-_+]/g, '.')
    .replace(/(\d)(?=[^\d.])|([^\d.])(?=\d)/g, '$1$2.')
    .split('.')
    .filter((part) => part !== '');

function versionCompare(a: string, b: string): number {
  const left = phpParts(a);
  const right = phpParts(b);
  const isNumber = (part: string) => /^\d+$/.test(part);
  for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
    const [x, y] = [left[i]!, right[i]!];
    const order =
      isNumber(x) && isNumber(y)
        ? compareDigits(x, y)
        : Math.sign(special(isNumber(x) ? '#' : x) - special(isNumber(y) ? '#' : y));
    if (order !== 0) return order;
  }
  // The longer one: a number left over makes it newer, a word compares with a number's place.
  const rest = left.length > right.length ? left[right.length] : right[left.length];
  if (rest === undefined) return 0;
  const longer = isNumber(rest) ? 1 : Math.sign(special(rest) - special('#'));
  return left.length > right.length ? longer : -longer;
}

/** Composer's normal form: four numbers, then its stability suffix (`1.2` → `1.2.0.0`, `v2.1.0-RC1` → `2.1.0.0-RC1`). */
function composerNormal(version: string): string | null {
  const match = COMPOSER.exec(version);
  if (!match) return null;
  const numbers = [1, 2, 3, 4].map((i) => match[i] ?? '0').join('.');
  return `${numbers}${match[5] ?? ''}`;
}

// ── PyPI: PEP 440 ───────────────────────────────────────────────────────────────────────────────────────────────────

const PEP440 =
  /^v?(?:(\d{1,16})!)?(\d{1,32}(?:\.\d{1,32}){0,15})(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\d{0,16}))?(?:-(\d{1,16})|[-_.]?(?:post|rev|r)[-_.]?(\d{0,16}))?(?:[-_.]?(dev)[-_.]?(\d{0,16}))?(?:\+[a-z0-9]+(?:[-_.][a-z0-9]+)*)?$/;

const PRE_RANK: Readonly<Record<string, number>> = {
  a: 0,
  alpha: 0,
  b: 1,
  beta: 1,
  c: 2,
  rc: 2,
  pre: 2,
  preview: 2,
};

/** PEP 440's sort key (packaging's _cmpkey): epoch, release less trailing zeros, then pre, post and dev. */
function pep440Key(version: string): number[][] | null {
  const m = PEP440.exec(version.toLowerCase());
  if (!m) return null;
  const release = m[2]!.split('.').map(Number);
  while (release.length > 1 && release.at(-1) === 0) release.pop();
  const hasPre = m[3] !== undefined;
  const post = m[5] ?? m[6];
  const dev = m[7] !== undefined ? Number(m[8] || 0) : null;
  // A dev release of a final version sorts before its pre-releases; no pre-release sorts after them.
  const pre = hasPre
    ? [PRE_RANK[m[3]!]!, Number(m[4] || 0)]
    : post === undefined && dev !== null
      ? [-Infinity]
      : [Infinity];
  return [
    [Number(m[1] ?? 0)],
    release,
    pre,
    [post === undefined ? -Infinity : Number(post || 0)],
    [dev ?? Infinity],
  ];
}

function compareKeys(a: number[][], b: number[][]): number {
  for (let i = 0; i < a.length; i += 1) {
    const [x, y] = [a[i]!, b[i]!];
    for (let j = 0; j < Math.max(x.length, y.length); j += 1) {
      const [left, right] = [x[j] ?? 0, y[j] ?? 0];
      if (left !== right) return left < right ? -1 : 1;
    }
  }
  return 0;
}

// ── RubyGems: Gem::Version ──────────────────────────────────────────────────────────────────────────────────────────

const GEM = /^\d[0-9A-Za-z]*(?:[.-][0-9A-Za-z]+)*$/;

/** Gem::Version's segments, with the trailing zeros of the release and of the pre-release dropped. */
function gemSegments(version: string): (number | string)[] {
  const segments = (version.match(/\d+|[A-Za-z]+/g) ?? []).map((s) => (/^\d/.test(s) ? Number(s) : s));
  const firstWord = segments.findIndex((s) => typeof s === 'string');
  const trim = (part: (number | string)[]) => {
    while (part.length > 0 && part.at(-1) === 0) part.pop();
    return part;
  };
  return firstWord === -1
    ? trim(segments)
    : [...trim(segments.slice(0, firstWord)), ...trim(segments.slice(firstWord))];
}

function compareGem(a: string, b: string): number {
  const left = gemSegments(a);
  const right = gemSegments(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const [x, y] = [left[i] ?? 0, right[i] ?? 0];
    if (x === y) continue;
    // A word is a pre-release: below any number.
    if (typeof x === 'string' && typeof y === 'number') return -1;
    if (typeof x === 'number' && typeof y === 'string') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

// ── By ecosystem ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Checks both versions, then compares them; null when either isn't the ecosystem's. */
const checked =
  (valid: (version: string) => boolean, compare: Compare) =>
  (a: string, b: string): number | null =>
    valid(a) && valid(b) ? compare(a, b) : null;

function orderFor(ecosystem: string): ((a: string, b: string) => number | null) | null {
  const base = ecosystem.split(':')[0];
  switch (base) {
    case 'Debian':
    case 'Ubuntu':
      return checked(isDpkgVersion, compareDpkgVersions);
    case 'AlmaLinux':
    case 'Rocky Linux':
    case 'Red Hat':
      return checked(isRpmVersion, compareRpmVersions);
    case 'npm':
    case 'crates.io':
    case 'Go':
      return (a, b) => {
        const [x, y] = [SEMVER.exec(a), SEMVER.exec(b)];
        return x && y ? compareSemver(x, y) : null;
      };
    case 'Packagist':
      return (a, b) => {
        const [x, y] = [composerNormal(a), composerNormal(b)];
        return x !== null && y !== null ? versionCompare(x, y) : null;
      };
    case 'PyPI':
      return (a, b) => {
        const [x, y] = [pep440Key(a), pep440Key(b)];
        return x && y ? compareKeys(x, y) : null;
      };
    case 'RubyGems':
      return checked((version) => GEM.test(version), compareGem);
    default:
      return null;
  }
}

/**
 * -1, 0 or 1 as the ecosystem orders `a` and `b`; null when the ecosystem has no order here, or either text isn't one
 * of its versions.
 */
export function compareVersions(ecosystem: string, a: string, b: string): number | null {
  if (a.length > MAX_LENGTH || b.length > MAX_LENGTH) return null;
  const order = orderFor(ecosystem)?.(a, b);
  return order === undefined || order === null ? null : Math.sign(order);
}
