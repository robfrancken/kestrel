import type { FoundPackage } from './types';

// Monitor applet design §4.6 step 2 and MON-21 (WP 16.10): only public packages are ever sent. A package is private
// when its lockfile names a source other than its ecosystem's public registry, or when one of the project file's
// `monitor.privatePackages` patterns matches its name: the patterns always win. A private package is listed as
// "not checked (private)" and never leaves the computer.

/** The patterns that apply to a scan; `unknown` when a project file's `monitor` key failed its schema. */
export interface PrivateRules {
  patterns: readonly string[];
  /** Its patterns can't be known, so every package is private until the file is fixed. */
  unknown: boolean;
}

/**
 * Whether a pattern matches a whole name: `*` is any run of characters, anything else itself, case ignored (`acme/*`,
 * `@acme/*`). A walk that goes back only to the last `*`, so a pattern from a repository's file can't make it slow
 * the way a backtracking regular expression can.
 */
export function globMatches(pattern: string, name: string): boolean {
  const p = pattern.toLowerCase();
  const n = name.toLowerCase();
  let i = 0;
  let j = 0;
  let star = -1;
  let from = 0;
  while (j < n.length) {
    if (i < p.length && p[i] === '*') {
      star = i++;
      from = j;
    } else if (i < p.length && p[i] === n[j]) {
      i++;
      j++;
    } else if (star !== -1) {
      i = star + 1;
      j = ++from;
    } else return false;
  }
  while (p[i] === '*') i++;
  return i === p.length;
}

/** Whether each package is private under the rules. */
export function privateTest(rules: PrivateRules): (pkg: FoundPackage) => boolean {
  if (rules.unknown) return () => true;
  return (pkg) => pkg.privateSource || rules.patterns.some((pattern) => globMatches(pattern, pkg.name));
}
