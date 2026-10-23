import { describe, expect, it } from 'vitest';

import { affectedSteps } from '../retest';

// Review Phase 2 plan §3.1: which steps Update marks to re-test. Steps whose `paths` match a changed file; every step
// when the comparison isn't a clean fast-forward with every file listed, or the base changed.

const step = (id: string, paths: string[] = []) => ({ id, paths });
const ahead = (files: string[]) => ({ status: 'ahead' as const, files, truncated: false });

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
  });

  it('marks every step when commits came with no changed file listed: nothing tells what they changed', () => {
    expect(affectedSteps(steps, ahead([]), false)).toEqual(['sign-in', 'refunds', 'vat']);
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

  it('marks a step whose glob the matcher does not take, at once, on the shapes that hang Node’s matcher', () => {
    const hostile = ['{1..99999999}', '{1..50000}', '{a,b}'.repeat(16), '+(a|aa)', '[ab]/**'];
    const odd = [...hostile.map((glob, i) => step(`h${i}`, [glob])), step('slow', ['*a*a*a*a*a*a*a*a*b'])];
    const started = performance.now();
    const marked = affectedSteps(odd, ahead(['a'.repeat(61), 'app/a.php']), false);
    expect(performance.now() - started).toBeLessThan(100);
    expect(marked).toEqual(['h0', 'h1', 'h2', 'h3', 'h4']);
  });
});

describe('affectedSteps on the largest checklist the limits allow', () => {
  it('matches every glob against every file while that stays within its budget, and stays quick', () => {
    // 250 globs of 14 characters and 296 files of 17: 250 × 15 × 296 × 18, just under the budget.
    const steps = Array.from({ length: 5 }, (_, i) =>
      step(
        `s${i}`,
        Array.from({ length: 50 }, (_, j) => `app/${`R${i}-${j}`.padEnd(7, 'x')}/**`),
      ),
    );
    const files = Array.from({ length: 296 }, (_, i) => `app/Models/${String(i).padStart(3, '0')}.ph`);
    files[295] = 'app/R4-49xx/ab.ph';
    expect(new Set([...steps.flatMap((s) => s.paths), ...files].map((text) => text.length))).toEqual(
      new Set([14, 17]),
    );
    const started = performance.now();
    const marked = affectedSteps(steps, ahead(files), false);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(marked).toEqual(['s4']);
  });

  it('stays quick: past its matching budget, every step with paths is re-tested', () => {
    const steps = Array.from({ length: 100 }, (_, i) =>
      step(
        `s${i}`,
        Array.from({ length: 50 }, (_, j) => `resources/views/r${i}-${j}/**/*.blade.php`),
      ),
    );
    const files = Array.from({ length: 300 }, (_, i) => `app/Models/F${i}.php`);
    const started = performance.now();
    const marked = affectedSteps([...steps, step('plain')], ahead(files), false);
    expect(performance.now() - started).toBeLessThan(500);
    expect(marked).toEqual(steps.map((s) => s.id));
  });
});
