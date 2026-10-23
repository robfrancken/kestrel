// Review Phase 2 plan §3.1 and the security review of #301: the `paths` globs of a checklist step, matched against a
// comparison's changed files. Node's path.posix.matchesGlob compiles the glob on every call and backtracks for seconds,
// or forever, on some globs ({1..99999999}, +(a|aa), *a*a*a…b), and a checklist is repository text. So the core takes
// the subset `paths` are written in, compiles it once, and matches it in time bounded by the glob's and the path's
// lengths: `**` for any number of folders, `*` and `?` within a name, and one `{a,b}` group of at most ten
// alternatives. Anything else (negation, ranges, classes, extglobs, escapes, nested or several groups) compiles to
// null, and its step is re-tested: cautious, never wrong. For the same reason `*` and `**` also match names that start
// with a dot, which Node's matcher skips.

/** A glob ready to match. One path costs at most `size × (its length + 1)` comparisons. */
export interface CompiledGlob {
  matches(file: string): boolean;
  size: number;
}

const ALTERNATIVES_MAX = 10;

/** Classes, extglobs and escapes. */
const UNSUPPORTED = /[[\]()\\]/;

const GLOBSTAR = Symbol('**');
type Segment = typeof GLOBSTAR | string;

/** The glob with its one `{a,b}` group expanded; null for any other use of braces. */
function alternatives(glob: string): string[] | null {
  const open = glob.indexOf('{');
  const close = glob.indexOf('}');
  if (open === -1 && close === -1) return [glob];
  if (
    open === -1 ||
    close < open ||
    glob.indexOf('{', open + 1) !== -1 ||
    glob.indexOf('}', close + 1) !== -1
  )
    return null;
  // `{a}` is no group, and `{1..9}` a range: neither is taken.
  const options = glob.slice(open + 1, close).split(',');
  if (options.length < 2 || options.length > ALTERNATIVES_MAX) return null;
  return options.map((option) => glob.slice(0, open) + option + glob.slice(close + 1));
}

// Both matchers below are the same wildcard loop, greedy with one backtrack point (the last star seen), on characters
// and on names: it compares each pair of pattern item and item at most once, so its cost is bounded by the product of
// their counts. It is written out twice, without callbacks, since it runs for every glob and changed file.

/** A name against a pattern of literal characters, `?` and `*`. */
function matchesName(pattern: string, name: string): boolean {
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < name.length) {
    if (pattern[i] === '*') {
      star = i++;
      mark = j;
    } else if (i < pattern.length && (pattern[i] === '?' || pattern[i] === name[j])) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++mark;
    } else return false;
  }
  while (pattern[i] === '*') i++;
  return i === pattern.length;
}

/** A path's names against the glob's segments, `**` matching any number of them. */
function matchesPath(segments: readonly Segment[], names: readonly string[]): boolean {
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < names.length) {
    const wanted = segments[i];
    if (wanted === GLOBSTAR) {
      star = i++;
      mark = j;
    } else if (wanted !== undefined && matchesName(wanted, names[j]!)) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++mark;
    } else return false;
  }
  while (segments[i] === GLOBSTAR) i++;
  return i === segments.length;
}

/** A folder's `**`, or a name's pattern with each run of `*` as one (`a**b` is `a*b`, as in git). */
const segment = (name: string): Segment => (name === '**' ? GLOBSTAR : name.replace(/\*+/g, '*'));

/** The glob compiled, or null when it uses what the matcher doesn't take (its step is then re-tested). */
export function compileGlob(glob: string): CompiledGlob | null {
  if (glob.startsWith('!') || UNSUPPORTED.test(glob)) return null;
  const expanded = alternatives(glob);
  if (expanded === null) return null;
  const compiled = expanded.map((alternative) => alternative.split('/').map(segment));
  return {
    size: expanded.reduce((sum, alternative) => sum + alternative.length + 1, 0),
    matches(file) {
      const names = file.split('/');
      return compiled.some((segments) => matchesPath(segments, names));
    },
  };
}
