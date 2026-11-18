import type { DeploySmokeCheck, SmokeCheckResult } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { runChecks } from '#core/applets/deploy/smoke/checks';

// Deploy Phase 4 plan §3.1.2 (DEPLOY-38): the checks run one at a time, each within its own time (30 s) and all within
// the run's (3 minutes). A check past its time errors with `timeout`; one the run's time cut short errors with
// `outOfTime`; the ones that never started are skipped with `outOfTime`. A failure doesn't stop the rest.

const sql = (id: string): DeploySmokeCheck => ({
  id,
  name: id.toUpperCase(),
  kind: 'sql',
  sql: 'select 1',
  expect: 'rows',
});

const passed = (check: DeploySmokeCheck): SmokeCheckResult => ({
  id: check.id,
  name: check.name,
  kind: 'sql',
  status: 'passed',
  ms: 1,
  reason: null,
  rows: 1,
  value: 1,
  matched: true,
  errorCode: null,
});

const never = (_check: DeploySmokeCheck, signal: AbortSignal): Promise<SmokeCheckResult> =>
  new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));

const signal = () => new AbortController().signal;

describe('running the checks', () => {
  it('runs them in order, one at a time, and goes on after a failure', async () => {
    const order: string[] = [];
    let running = 0;
    const results = await runChecks(
      [sql('a'), sql('b'), sql('c')],
      async (check) => {
        running++;
        expect(running).toBe(1);
        order.push(check.id);
        await new Promise((resolve) => setTimeout(resolve, 2));
        running--;
        if (check.id === 'b') throw new Error('boom');
        return passed(check);
      },
      { timing: { checkMs: 1000, runMs: 5000 }, signal: signal() },
    );
    expect(order).toEqual(['a', 'b', 'c']);
    expect(results.map((r) => [r.id, r.status, r.reason])).toEqual([
      ['a', 'passed', null],
      ['b', 'error', 'failed'],
      ['c', 'passed', null],
    ]);
  });

  it('errors a check past its own time with timeout, and aborts it', async () => {
    let aborted = false;
    const results = await runChecks(
      [sql('slow'), sql('fast')],
      (check, abort) => {
        if (check.id === 'fast') return Promise.resolve(passed(check));
        abort.addEventListener('abort', () => (aborted = true));
        return never(check, abort);
      },
      { timing: { checkMs: 20, runMs: 5000 }, signal: signal() },
    );
    expect(aborted).toBe(true);
    expect(results[0]).toMatchObject({ id: 'slow', status: 'error', reason: 'timeout', rows: null });
    expect(results[1]).toMatchObject({ id: 'fast', status: 'passed' });
  });

  it('cuts a check short at the run’s time with outOfTime, and skips the rest', async () => {
    const results = await runChecks([sql('a'), sql('b'), sql('c')], never, {
      // Wide margins: the second check starts with about 150 ms of the run left, well under its own 300 ms.
      timing: { checkMs: 300, runMs: 450 },
      signal: signal(),
    });
    expect(results.map((r) => [r.id, r.status, r.reason])).toEqual([
      ['a', 'error', 'timeout'],
      ['b', 'error', 'outOfTime'],
      ['c', 'skipped', 'outOfTime'],
    ]);
    expect(results[2]?.ms).toBeNull();
  });

  it('tells each result as it lands', async () => {
    const seen: number[] = [];
    await runChecks([sql('a'), sql('b')], (check) => Promise.resolve(passed(check)), {
      timing: { checkMs: 1000, runMs: 5000 },
      signal: signal(),
      onResult: (results) => seen.push(results.length),
    });
    expect(seen).toEqual([1, 2]);
  });
});
