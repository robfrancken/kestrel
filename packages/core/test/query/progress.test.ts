import { describe, expect, it } from 'vitest';

import { createProgress } from '../../src/runtime/query/progress';

// query.resultProgress (spec 02 §5.10): at most 10 per second per result, and the last count always arrives.

function clock() {
  let at = 0;
  return { now: () => at, advance: (ms: number) => (at += ms) };
}

describe('createProgress', () => {
  it('sends at most one update per 100 ms', () => {
    const time = clock();
    const sent: number[] = [];
    const progress = createProgress({ now: time.now, send: (n) => sent.push(n) });
    progress.update(10);
    progress.update(20);
    time.advance(50);
    progress.update(30);
    time.advance(50);
    progress.update(40);
    expect(sent).toEqual([10, 40]);
  });

  it('flushes the last count, waiting out the interval when one was just sent', async () => {
    const time = clock();
    const sent: number[] = [];
    const waits: number[] = [];
    const progress = createProgress({
      now: time.now,
      send: (n) => sent.push(n),
      sleep: (ms) => {
        waits.push(ms);
        time.advance(ms);
        return Promise.resolve();
      },
    });
    progress.update(10);
    time.advance(30);
    progress.update(25);
    await progress.flush();
    expect(sent).toEqual([10, 25]);
    expect(waits).toEqual([70]);
    await progress.flush();
    expect(sent).toEqual([10, 25]);
  });

  it('flushes zero rows once for an empty result', async () => {
    const sent: number[] = [];
    const progress = createProgress({ now: clock().now, send: (n) => sent.push(n) });
    await progress.flush();
    expect(sent).toEqual([0]);
  });
});
