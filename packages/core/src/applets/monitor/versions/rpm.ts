// The RPM version order, computed as rpm's own `rpmvercmp` and `rpmverCmp` compute it (monitor applet design §4.4,
// "Updates and the kernel": which installed `kernel-core` is newest; §4.6 step 6: the first fixed version above the
// installed one, for Rocky Linux and AlmaLinux). A version is an EVR, `[epoch:]version[-release]`: the epoch is the
// leading digits before a colon (0 when there are none), the release the text after the last hyphen. Epochs, then
// versions, then releases are compared with rpmvercmp; when either side has no release, rpm compares epoch and version
// only. rpmvercmp walks both texts a segment at a time: every character other than a letter, a digit, `~` or `^` only
// separates segments; `~` sorts before everything, even the end of the text; `^` sorts after the end of the text but
// before anything else; a run of digits beats a run of letters, digit runs compare as numbers (leading zeros ignored)
// and letter runs as ASCII. Text read from a Server is checked with isRpmVersion before it is compared. The comparison
// is linear in the texts' lengths, so it is safe on any input.

/** The longest version text a Server may send; longer text is refused before anything else is checked. */
const MAX_LENGTH = 128;
/** rpm stores an epoch as an unsigned 32-bit number. */
const MAX_EPOCH = 4_294_967_295;
const EPOCH = /^\d+$/;
/** A version or a release: rpmbuild's characters, less its macro characters, starting with a letter or a digit. */
const PART = /^[A-Za-z0-9][A-Za-z0-9._+~^]*$/;
const COLON = 0x3a;
const TILDE = 0x7e;
const CARET = 0x5e;

interface Evr {
  /** The leading digits before a colon, or null when the text doesn't start with digits and a colon. */
  epoch: string | null;
  version: string;
  /** The text after the last hyphen, or null when there is no hyphen. */
  release: string | null;
}

/** The character code at `index`, or 0 past the end (C's terminating NUL, which rpm's loop reads as the end). */
const code = (text: string, index: number): number => (index < text.length ? text.charCodeAt(index) : 0);
const isDigit = (char: number): boolean => char >= 0x30 && char <= 0x39;
const isLetter = (char: number): boolean => (char >= 0x41 && char <= 0x5a) || (char >= 0x61 && char <= 0x7a);
const isSeparator = (char: number): boolean =>
  char !== 0 && !isDigit(char) && !isLetter(char) && char !== TILDE && char !== CARET;

/** Splits `text` as rpm's parseEVR does: the epoch at a colon after the leading digits, the release at the last hyphen. */
function split(text: string): Evr {
  let digits = 0;
  while (isDigit(code(text, digits))) digits++;
  const epoch = code(text, digits) === COLON ? text.slice(0, digits) : null;
  const hyphen = text.lastIndexOf('-');
  return {
    epoch,
    version: text.slice(epoch === null ? 0 : digits + 1, hyphen === -1 ? text.length : hyphen),
    release: hyphen === -1 ? null : text.slice(hyphen + 1),
  };
}

/** One segment's text, with a numeric segment's leading zeros dropped. */
const segment = (text: string, from: number, to: number, numeric: boolean): string => {
  let start = from;
  while (numeric && start < to && code(text, start) === 0x30) start++;
  return text.slice(start, to);
};

/** rpm's `rpmvercmp`: compares two epochs, versions or releases; -1, 0 or 1. */
function rpmvercmp(a: string, b: string): number {
  if (a === b) return 0;
  let i = 0;
  let j = 0;
  while (code(a, i) !== 0 || code(b, j) !== 0) {
    while (isSeparator(code(a, i))) i++;
    while (isSeparator(code(b, j))) j++;
    const x = code(a, i);
    const y = code(b, j);
    if (x === TILDE || y === TILDE) {
      if (x !== TILDE) return 1;
      if (y !== TILDE) return -1;
      i++;
      j++;
      continue;
    }
    if (x === CARET || y === CARET) {
      if (x === 0) return -1;
      if (y === 0) return 1;
      if (x !== CARET) return 1;
      if (y !== CARET) return -1;
      i++;
      j++;
      continue;
    }
    if (x === 0 || y === 0) break;
    const numeric = isDigit(x);
    const inSegment = numeric ? isDigit : isLetter;
    let endA = i;
    while (inSegment(code(a, endA))) endA++;
    let endB = j;
    while (inSegment(code(b, endB))) endB++;
    // A digit run against a letter run: the digits are newer.
    if (endB === j) return numeric ? 1 : -1;
    const left = segment(a, i, endA, numeric);
    const right = segment(b, j, endB, numeric);
    if (numeric && left.length !== right.length) return left.length > right.length ? 1 : -1;
    if (left !== right) return left < right ? -1 : 1;
    i = endA;
    j = endB;
  }
  if (code(a, i) === 0 && code(b, j) === 0) return 0;
  return code(a, i) === 0 ? -1 : 1;
}

/**
 * Compares two RPM EVRs as rpm does: -1 when `a` is older than `b`, 0 when rpm holds them equal (`2.0` and `2_0`,
 * `0:1.0-1` and `1.0-1`, and `1.0` and `1.0-5`, since a missing release isn't compared), 1 when `a` is newer. Check
 * text from a Server with isRpmVersion first: on text rpm would refuse, the order is still rpm's but means little.
 */
export function compareRpmVersions(a: string, b: string): number {
  const left = split(a);
  const right = split(b);
  return (
    rpmvercmp(left.epoch || '0', right.epoch || '0') ||
    rpmvercmp(left.version, right.version) ||
    (left.release === null || right.release === null ? 0 : rpmvercmp(left.release, right.release))
  );
}

/**
 * Whether `text` is an EVR rpm builds, and no longer than 128 characters: an optional epoch of digits (at most 2^32-1)
 * and a colon, a version and an optional release after one hyphen, each starting with a letter or a digit and holding
 * only letters, digits and `._+~^`. No whitespace, no second hyphen or colon, and nothing empty: `1:`, `:1.0` and
 * `1.0-` are refused.
 */
export function isRpmVersion(text: string): boolean {
  if (text.length === 0 || text.length > MAX_LENGTH) return false;
  const { epoch, version, release } = split(text);
  if (epoch !== null && (!EPOCH.test(epoch) || Number(epoch) > MAX_EPOCH)) return false;
  return PART.test(version) && (release === null || PART.test(release));
}
