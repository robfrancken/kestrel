import type { CellValue } from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import { collect } from './sessions';
import { closeAll, connect } from './servers';

// WP 5.5 Task 3.3 against ClickHouse 26.8 (the dev run): each kind of parameter through `SELECT ?`.

afterAll(closeAll);

describe('parameters: ClickHouse 26.8', () => {
  it('binds each kind of value', async () => {
    const session = await connect();
    const cases: [CellValue, CellValue][] = [
      [null, null],
      [true, true],
      [42, 42],
      [1.5, 1.5],
      [
        { $t: 'bigint', v: '18446744073709551615' },
        { $t: 'bigint', v: '18446744073709551615' },
      ],
      [
        { $t: 'decimal', v: '-1.50' },
        { $t: 'decimal', v: '-1.5' },
      ],
      ["it's\t\\ \n€", "it's\t\\ \n€"],
      [
        { $t: 'date', v: '2026-10-28' },
        { $t: 'date', v: '2026-10-28' },
      ],
      [
        { $t: 'timestamp', v: '2026-10-28 18:04:56.123456789 +05:30', tz: true },
        { $t: 'timestamp', v: '2026-10-28 12:34:56.123456789 +00:00', tz: true },
      ],
      [{ $t: 'bytes', base64: Buffer.from([0x41, 0x00, 0x27]).toString('base64') }, "A\u0000'"],
      [
        { $t: 'array', v: [1, null, 3] },
        { $t: 'array', v: [1, null, 3] },
      ],
      [
        { $t: 'array', v: ["a'b", 'c\\d'] },
        { $t: 'array', v: ["a'b", 'c\\d'] },
      ],
    ];
    for (const [param, expected] of cases) {
      const opts = collect({ params: [param] });
      await session.execute('SELECT ?', opts);
      expect(opts.batches.flat()[0]?.[0], JSON.stringify(param)).toEqual(expected);
    }
  });

  it('leaves the ternary operator alone', async () => {
    const session = await connect();
    const opts = collect({ params: [2] });
    await session.execute('SELECT 1 > 0 ? ? : 0', opts);
    expect(opts.batches.flat()).toEqual([[2]]);
  });
});
