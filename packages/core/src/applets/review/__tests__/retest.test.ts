import { describe, expect, it } from 'vitest';

import { affectedSteps, matchesGlob } from '../retest';

// Review Phase 2 plan §3.1: which steps Update marks to re-test. Steps whose `paths` match a changed file; every step
// when the comparison isn't a clean fast-forward with every file listed, or the base changed.

const step = (id: string, paths: string[] = []) => ({ id, paths });
const ahead = (files: string[]) => ({ status: 'ahead' as const, files, truncated: false });

describe('matchesGlob', () => {
  it('matches repository paths as git globs do: ** across folders, * and ? within one, {a,b}', () => {
    expect(matchesGlob('app/Refunds/**', 'app/Refunds/Totals.php')).toBe(true);
    expect(matchesGlob('app/Refunds/**', 'app/Refunds/Deep/Er.php')).toBe(true);
    expect(matchesGlob('app/*.php', 'app/Order.php')).toBe(true);
    expect(matchesGlob('app/*.php', 'app/Refunds/Totals.php')).toBe(false);
    expect(matchesGlob('resources/views/{refunds,orders}/**', 'resources/views/orders/index.blade.php')).toBe(
      true,
    );
    expect(matchesGlob('app/?.php', 'app/A.php')).toBe(true);
    expect(matchesGlob('app/Refunds/**', 'app/RefundsX/a.php')).toBe(false);
    expect(matchesGlob('**/*.php', 'a/b/c.php')).toBe(true);
  });

  it('stays quick on a pattern built to backtrack', () => {
    const started = performance.now();
    expect(matchesGlob(`aaaaa${'*'.repeat(30)}b`, 'a'.repeat(40))).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe('affectedSteps', () => {
  const steps = [
    step('sign-in'),
    step('refunds', ['app/Refunds/**', 'resources/views/refunds/**']),
    step('vat', ['app/Tax/*.php']),
  ];

  it('names the steps whose paths match a changed file, and carries the ones without paths', () => {
    expect(affectedSteps(steps, ahead(['app/Refunds/Totals.php']), false)).toEqual(['refunds']);
    expect(affectedSteps(steps, ahead(['app/Tax/Vat.php', 'README.md']), false)).toEqual(['vat']);
    expect(affectedSteps(steps, ahead(['README.md']), false)).toEqual([]);
    expect(affectedSteps(steps, ahead([]), false)).toEqual([]);
  });

  it('counts both names of a rename, since the comparison lists both', () => {
    expect(affectedSteps(steps, ahead(['app/Payouts/Totals.php', 'app/Refunds/Totals.php']), false)).toEqual([
      'refunds',
    ]);
  });

  it('marks every step when the comparison is not a clean fast-forward, is cut off, or the base changed', () => {
    const all = ['sign-in', 'refunds', 'vat'];
    for (const status of ['diverged', 'behind', 'unknown'] as const)
      expect(affectedSteps(steps, { status, files: [], truncated: false }, false), status).toEqual(all);
    expect(affectedSteps(steps, { status: 'ahead', files: ['README.md'], truncated: true }, false)).toEqual(
      all,
    );
    expect(affectedSteps(steps, ahead([]), true)).toEqual(all);
    // identical with the same base: nothing changed.
    expect(affectedSteps(steps, { status: 'identical', files: [], truncated: false }, false)).toEqual([]);
  });

  it('marks a step whose glob is negated rather than guess what it leaves out', () => {
    const odd = [step('negated', ['!docs/**']), step('fine', ['docs/**'])];
    expect(affectedSteps(odd, ahead(['app/a.php']), false)).toEqual(['negated']);
  });
});

describe('affectedSteps on the largest checklist the limits allow', () => {
  it('stays quick: past its matching budget, every step with paths is re-tested', () => {
    const steps = Array.from({ length: 100 }, (_, i) =>
      step(`s${i}`, Array.from({ length: 50 }, (_, j) => `resources/views/r${i}-${j}/**/*.blade.php`)),
    );
    const files = Array.from({ length: 300 }, (_, i) => `app/Models/F${i}.php`);
    const started = performance.now();
    const marked = affectedSteps([...steps, step('plain')], ahead(files), false);
    expect(performance.now() - started).toBeLessThan(500);
    expect(marked).toEqual(steps.map((s) => s.id));
  });
});
