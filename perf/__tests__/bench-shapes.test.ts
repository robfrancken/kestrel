import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { BUDGETS } from '../budgets.ts';

// Every PERF ID in budgets.ts has a benchmark file (perf/bench/perf-<n>-<name>.ts) that declares that id and is
// registered with the harness (which takes each benchmark's requirements from budgets.ts). The benchmarks
// themselves drive the app and run with `pnpm perf`, not here.

const benchDir = path.join(import.meta.dirname, '..', 'bench');
const files = readdirSync(benchDir).filter((name) => /^perf-\d+-.+\.ts$/.test(name));
const registry = readFileSync(path.join(benchDir, 'index.ts'), 'utf8');

describe('benchmarks', () => {
  it.each(BUDGETS.map((budget) => budget.id))('%s has a benchmark', (id) => {
    const number = id.replace('PERF-', '');
    const file = files.find((name) => name.startsWith(`perf-${number}-`));
    expect(file, `perf/bench/perf-${number}-*.ts`).toBeDefined();
    const source = readFileSync(path.join(benchDir, file!), 'utf8');
    expect(source).toContain(`id: '${id}'`);
    expect(registry).toContain(`./${file!.replace(/\.ts$/, '')}`);
  });

  it('has no benchmark without a budget', () => {
    expect(files.map((name) => `PERF-${name.split('-')[1]}`).sort()).toEqual(
      BUDGETS.map((budget) => budget.id).sort(),
    );
  });
});
