import { describe, expect, it } from 'vitest';

import { compileGlob } from '../glob';

// Review Phase 2 plan §3.1 and the security review of #301: a step's `paths` globs, compiled once and matched in time
// bounded by the glob's and the path's lengths. What the matcher doesn't take compiles to null: its step is re-tested.

const matches = (glob: string, file: string): boolean => {
  const compiled = compileGlob(glob);
  if (compiled === null) throw new Error(`${glob} did not compile`);
  return compiled.matches(file);
};

/** Runs `run` and fails when it takes longer than `ms`. */
function quick<T>(ms: number, run: () => T): T {
  const started = performance.now();
  const result = run();
  expect(performance.now() - started).toBeLessThan(ms);
  return result;
}

describe('compileGlob', () => {
  it('matches repository paths as git globs do: ** across folders, * and ? within one, {a,b}', () => {
    expect(matches('app/Refunds/**', 'app/Refunds/Totals.php')).toBe(true);
    expect(matches('app/Refunds/**', 'app/Refunds/Deep/Er.php')).toBe(true);
    expect(matches('app/*.php', 'app/Order.php')).toBe(true);
    expect(matches('app/*.php', 'app/Refunds/Totals.php')).toBe(false);
    expect(matches('resources/views/{refunds,orders}/**', 'resources/views/orders/index.blade.php')).toBe(
      true,
    );
    expect(matches('resources/views/{refunds,orders}/**', 'resources/views/users/index.blade.php')).toBe(
      false,
    );
    expect(matches('app/?.php', 'app/A.php')).toBe(true);
    expect(matches('app/?.php', 'app/AB.php')).toBe(false);
    expect(matches('app/Refunds/**', 'app/RefundsX/a.php')).toBe(false);
    expect(matches('**/*.php', 'a/b/c.php')).toBe(true);
    expect(matches('**/*.php', 'c.php')).toBe(true);
    expect(matches('app/**/Totals.php', 'app/Totals.php')).toBe(true);
    expect(matches('app/**/Totals.php', 'app/a/b/Totals.php')).toBe(true);
    expect(matches('app/**/Totals.php', 'app/a/b/Totals.phpx')).toBe(false);
    expect(matches('README.md', 'README.md')).toBe(true);
    expect(matches('README.md', 'docs/README.md')).toBe(false);
    // `**` inside a name is one `*`, as in git.
    expect(matches('app/a**b.php', 'app/axxb.php')).toBe(true);
    expect(matches('app/a**b.php', 'app/x/b.php')).toBe(false);
  });

  it('also matches names that start with a dot, since a missed re-test is the worse mistake', () => {
    expect(matches('config/**', 'config/.env')).toBe(true);
    expect(matches('*.yml', '.travis.yml')).toBe(true);
  });

  it('takes one brace group of at most ten alternatives', () => {
    const ten = `{${Array.from({ length: 10 }, (_, i) => `d${i}`).join(',')}}/**`;
    expect(matches(ten, 'd9/x.php')).toBe(true);
    expect(compileGlob(`{${Array.from({ length: 11 }, (_, i) => `d${i}`).join(',')}}/**`)).toBeNull();
    expect(compileGlob('{a,b}/{c,d}')).toBeNull();
    expect(compileGlob('{a,{b,c}}')).toBeNull();
    expect(compileGlob('{a}')).toBeNull();
    expect(compileGlob('a}')).toBeNull();
    expect(compileGlob('{a,b')).toBeNull();
  });

  it('refuses what it does not take: negation, ranges, classes, extglobs and escapes', () => {
    for (const glob of [
      '!docs/**',
      '{1..9}.php',
      '[ab].php',
      'app/[!b].php',
      '+(a|aa)',
      '@(a|b)',
      '!(a)',
      '*(a)',
      '?(a)',
      'app/\\*.php',
    ])
      expect(compileGlob(glob), glob).toBeNull();
  });

  it('stays quick on the shapes that hang Node’s matcher', () => {
    // Each of these ran for seconds, or forever, in path.posix.matchesGlob (the security review of #301).
    quick(50, () => {
      expect(compileGlob('{1..99999999}')).toBeNull();
      expect(compileGlob('{1..50000}')).toBeNull();
      expect(compileGlob('{a,b}'.repeat(16))).toBeNull();
      expect(compileGlob('+(a|aa)')).toBeNull();
    });
    expect(quick(50, () => matches('*a*a*a*a*a*a*a*a*b', 'a'.repeat(61)))).toBe(false);
    expect(quick(50, () => matches(`aaaaa${'*'.repeat(30)}b`, 'a'.repeat(40)))).toBe(false);
  });

  it('stays quick on the longest glob against the longest path', () => {
    const name = 'a'.repeat(100);
    const deep = Array.from({ length: 10 }, () => name).join('/');
    const stars = `**/${'*a'.repeat(120)}*b/**/${'*a'.repeat(120)}*b`;
    expect(stars.length).toBeLessThanOrEqual(512);
    expect(quick(50, () => matches(stars, deep))).toBe(false);
    const folders = `${'*/'.repeat(255)}b`;
    expect(quick(50, () => matches(folders, `${'a/'.repeat(511)}c`))).toBe(false);
  });

  it('gives the size its cost is bounded by: its alternatives’ lengths, each plus one', () => {
    expect(compileGlob('app/**')?.size).toBe(7);
    expect(compileGlob('{a,bb}/x')?.size).toBe(4 + 5);
  });
});
