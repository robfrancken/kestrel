import type { QueryProgress } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { bytesText, ProgressThrottle, progressOf, readNotice } from '../src/progress';
import { fakeClickhouse, rowsReply } from './support/fake-clickhouse';
import { collect, connected } from './sessions';

// Plan §2.9: progress lines into QueryProgress, at most four a second, and the last one always.

const line = (rows: number, ms: number, total = '0') => ({
  read_rows: String(rows),
  read_bytes: String(rows * 8),
  total_rows_to_read: total,
  elapsed_ns: String(ms * 1e6),
});

describe('progressOf', () => {
  it('reads the counters, with no total for 0', () => {
    expect(progressOf(line(10, 12, '100'))).toEqual({
      readRows: 10,
      readBytes: 80,
      totalRows: 100,
      elapsedMs: 12,
    });
    expect(progressOf(line(10, 12)).totalRows).toBeNull();
    expect(progressOf({})).toEqual({ readRows: 0, readBytes: 0, totalRows: null, elapsedMs: 0 });
  });
});

describe('ProgressThrottle', () => {
  it('passes at most four a second of lines every 10 ms, and always the last', () => {
    let now = 0;
    const sent: QueryProgress[] = [];
    const throttle = new ProgressThrottle(
      (p) => sent.push(p),
      () => now,
    );
    for (let ms = 0; ms <= 2000; ms += 10) {
      now = ms;
      throttle.push(progressOf(line(ms, ms)));
    }
    throttle.flush();
    expect(sent.length).toBeLessThanOrEqual(10);
    for (let i = 1; i < sent.length - 1; i++)
      expect((sent[i]?.elapsedMs ?? 0) - (sent[i - 1]?.elapsedMs ?? 0)).toBeGreaterThanOrEqual(250);
    expect(sent.at(-1)?.elapsedMs).toBe(2000);
    throttle.flush();
    expect(sent.at(-1)?.elapsedMs).toBe(2000);
    expect(sent.filter((p) => p.elapsedMs === 2000)).toHaveLength(1);
  });

  it('reaches the statement’s onProgress, ending with the last line', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => ({ progress: line(i + 1, i) }));
    const fake = fakeClickhouse({
      answer: (call) =>
        call.sql === 'SELECT 42'
          ? {
              ...rowsReply([['n', 'UInt8']], [[1]]),
              lines: [...rowsReply([['n', 'UInt8']], [[1]]).lines!, ...lines],
            }
          : null,
    });
    const session = await connected(fake);
    const opts = collect();
    await session.execute('SELECT 42', opts);
    expect(opts.progress.length).toBeGreaterThanOrEqual(1);
    expect(opts.progress.length).toBeLessThanOrEqual(2);
    expect(opts.progress.at(-1)?.readRows).toBe(40);
  });
});

describe('the final notice', () => {
  it('counts with separators and binary units', () => {
    expect(
      readNotice({ readRows: 100_000_000, readBytes: 800_000_000, totalRows: null, elapsedMs: 2345 }),
    ).toBe('Read 100,000,000 rows (762.9 MiB) in 2.3 s.');
    expect(readNotice({ readRows: 1, readBytes: 8, totalRows: null, elapsedMs: 1001 })).toBe(
      'Read 1 row (8 bytes) in 1.0 s.',
    );
    expect(readNotice({ readRows: 0, readBytes: 0, totalRows: null, elapsedMs: 5000 })).toBeNull();
    expect(readNotice(null)).toBeNull();
    expect(bytesText(1536)).toBe('1.5 KiB');
  });
});
