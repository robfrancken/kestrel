import { describe, expect, it } from 'vitest';

import { CapReached, writeLines, YIELD_BYTES } from '#core/snapshots/rows/take';

// The review of #374 (WP 13.19b): a rows snapshot's sink writes about 1 MiB at a time and yields to the event loop
// between writes, so a wide table never blocks the core; past the snapshot's room it stops.

const wide = (count: number) => Array.from({ length: count }, (_, n) => [n, 'x'.repeat(100_000)]);

describe('a rows snapshot’s sink', () => {
  it('writes about 1 MiB at a time, yielding between writes, every line once', async () => {
    const written: string[] = [];
    let pauses = 0;
    const budget = { bytes: 0, room: Number.MAX_SAFE_INTEGER };
    await writeLines(
      (text) => {
        written.push(text);
        return Promise.resolve();
      },
      wide(40),
      budget,
      () => {
        pauses += 1;
        return Promise.resolve();
      },
    );
    expect(written.length).toBeGreaterThanOrEqual(3);
    for (const text of written) expect(Buffer.byteLength(text)).toBeLessThanOrEqual(YIELD_BYTES + 100_100);
    expect(pauses).toBeGreaterThanOrEqual(written.length - 1);
    const lines = written.join('').split('\n').filter(Boolean);
    expect(lines.map((line) => (JSON.parse(line) as [number])[0])).toEqual([...Array(40).keys()]);
    expect(budget.bytes).toBe(Buffer.byteLength(written.join('')));
  });

  it('stops past the snapshot’s room', async () => {
    const budget = { bytes: 0, room: 250_000 };
    await expect(writeLines(() => Promise.resolve(), wide(5), budget)).rejects.toBeInstanceOf(CapReached);
  });
});
