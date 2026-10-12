import { appendFileSync } from 'node:fs';

import { test } from '@playwright/test';

import { budgetFor } from '../budgets';
import type { BenchOutcome, Sample } from '../types';
import { missing } from './harness';
import { BENCHMARKS } from './index';

// One test per benchmark; perf/run.ts selects them with PERF_IDS, sets the run count with PERF_RUNS, and reads each
// outcome back from PERF_OUT (one JSON line per benchmark). A benchmark whose requirement is missing is skipped
// and says so; one that throws is an error, never a hang (every run has a time limit).

const selected = new Set((process.env['PERF_IDS'] ?? '').split(',').filter(Boolean));
const runs = Number(process.env['PERF_RUNS'] ?? '5');
const out = process.env['PERF_OUT'];

function record(outcome: BenchOutcome): void {
  if (out) appendFileSync(out, `${JSON.stringify(outcome)}\n`);
  const values = outcome.samples.map((sample) => JSON.stringify(sample)).join(' ');
  console.log(`${outcome.id}: ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ''} ${values}`);
}

for (const bench of BENCHMARKS) {
  test(bench.id, async () => {
    test.skip(selected.size > 0 && !selected.has(bench.id), 'not selected');
    test.setTimeout(bench.runTimeoutMs * runs + 120_000);
    const outcome: BenchOutcome = { id: bench.id, status: 'ok', samples: [], details: [] };
    for (const need of budgetFor(bench.id).needs) {
      const reason = await missing(need);
      if (reason === null) continue;
      record({ ...outcome, status: 'skipped', reason, missing: need });
      return;
    }
    try {
      for (let run = 0; run < runs; run++) {
        const result = await bench.run();
        if ('skip' in result) {
          record({ ...outcome, status: 'skipped', reason: result.skip });
          return;
        }
        outcome.samples.push(result.sample satisfies Sample);
        outcome.details?.push(result.detail ?? {});
      }
      record(outcome);
    } catch (error) {
      record({
        ...outcome,
        status: 'error',
        reason: error instanceof Error ? error.message.split('\n')[0] : String(error),
      });
      throw error;
    }
  });
}
