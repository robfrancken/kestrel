// Debian's version order (Debian policy §5.6.12), computed as dpkg's own `verrevcmp` and `dpkg_version_compare`
// compute it (monitor applet design §4.4, "Updates and the kernel": which installed `linux-image-*` is newest; §4.6
// step 6: the first fixed version above the installed one). A version is `[epoch:]upstream[-revision]`: the epoch is
// the text before the first colon (0 when there is none), the revision the text after the last hyphen (empty when
// there is none, which orders as "0"). Epochs, then upstreams, then revisions are compared, each as runs of non-digits
// and digits: `~` sorts before everything, even the end of the text, then letters, then every other character, and
// digit runs compare as numbers, leading zeros ignored. Text read from a Server is checked with isDpkgVersion before
// it is compared. The comparison is linear in the texts' lengths, so it is safe on any input.

/** The longest version text a Server may send; longer text is refused before anything else is checked. */
const MAX_LENGTH = 128;
/** dpkg refuses an epoch above C's INT_MAX. */
const MAX_EPOCH = 2_147_483_647;
const EPOCH = /^\d+$/;
const UPSTREAM = /^\d[A-Za-z0-9.+~:-]*$/;
const REVISION = /^[A-Za-z0-9.+~]+$/;
const ZERO = 0x30;
const NINE = 0x39;
const TILDE = 0x7e;

interface DpkgVersion {
  /** The text before the first colon, or null when there is no colon. */
  epoch: string | null;
  upstream: string;
  /** The text after the last hyphen, or null when there is no hyphen. */
  revision: string | null;
}

/** Splits `text` as dpkg's parseversion does: the epoch at the first colon, the revision at the last hyphen. */
function split(text: string): DpkgVersion {
  const colon = text.indexOf(':');
  const rest = text.slice(colon + 1);
  const hyphen = rest.lastIndexOf('-');
  return {
    epoch: colon === -1 ? null : text.slice(0, colon),
    upstream: hyphen === -1 ? rest : rest.slice(0, hyphen),
    revision: hyphen === -1 ? null : rest.slice(hyphen + 1),
  };
}

/** The character code at `index`, or 0 past the end (C's terminating NUL, which dpkg's loop reads as the end). */
const code = (text: string, index: number): number => (index < text.length ? text.charCodeAt(index) : 0);
const isDigit = (char: number): boolean => char >= ZERO && char <= NINE;
const isLetter = (char: number): boolean => (char >= 0x41 && char <= 0x5a) || (char >= 0x61 && char <= 0x7a);

/** dpkg's `order`: a character's weight outside a digit run (`~`, then the end and digits, letters, the rest). */
function weight(char: number): number {
  if (isDigit(char) || char === 0) return 0;
  if (isLetter(char)) return char;
  if (char === TILDE) return -1;
  return char + 256;
}

/** dpkg's `verrevcmp`: compares two epochs, upstreams or revisions; negative, 0 or positive. */
function compareParts(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (code(a, i) !== 0 || code(b, j) !== 0) {
    while ((code(a, i) !== 0 && !isDigit(code(a, i))) || (code(b, j) !== 0 && !isDigit(code(b, j)))) {
      const difference = weight(code(a, i)) - weight(code(b, j));
      if (difference !== 0) return difference;
      i++;
      j++;
    }
    while (code(a, i) === ZERO) i++;
    while (code(b, j) === ZERO) j++;
    let firstDifference = 0;
    while (isDigit(code(a, i)) && isDigit(code(b, j))) {
      if (firstDifference === 0) firstDifference = code(a, i) - code(b, j);
      i++;
      j++;
    }
    if (isDigit(code(a, i))) return 1;
    if (isDigit(code(b, j))) return -1;
    if (firstDifference !== 0) return firstDifference;
  }
  return 0;
}

/**
 * Compares two Debian versions as dpkg does: -1 when `a` is older than `b`, 0 when dpkg holds them equal (`1.0` and
 * `1.0-0`, `1.09` and `1.9`), 1 when `a` is newer. Check text from a Server with isDpkgVersion first: on text dpkg
 * would refuse, the order is still total but is no longer dpkg's.
 */
export function compareDpkgVersions(a: string, b: string): number {
  const left = split(a);
  const right = split(b);
  return Math.sign(
    compareParts(left.epoch ?? '', right.epoch ?? '') ||
      compareParts(left.upstream, right.upstream) ||
      compareParts(left.revision ?? '', right.revision ?? ''),
  );
}

/**
 * Whether `text` is a version dpkg accepts without a warning, and no longer than 128 characters: an optional epoch of
 * digits (at most INT_MAX) and a colon, an upstream that starts with a digit and holds only letters, digits and
 * `.+~:-`, and an optional non-empty revision after the last hyphen that holds only letters, digits and `.+~`. No
 * whitespace, and nothing empty: `1:`, `:1.0` and `1.0-` are refused.
 */
export function isDpkgVersion(text: string): boolean {
  if (text.length === 0 || text.length > MAX_LENGTH) return false;
  const { epoch, upstream, revision } = split(text);
  if (epoch !== null && (!EPOCH.test(epoch) || Number(epoch) > MAX_EPOCH)) return false;
  return UPSTREAM.test(upstream) && (revision === null || REVISION.test(revision));
}
