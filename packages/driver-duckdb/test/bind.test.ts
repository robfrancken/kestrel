import type { CellValue } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { connectDuckdb, type DuckdbSession } from '../src/session';
import { params, run } from './support';

// WP 5.4 plan §2.9: `$n` parameters, bound with their types (WP 5.13's parameterStyle 'dollarNumber').

let session: DuckdbSession;
beforeAll(async () => {
  session = await connectDuckdb(params(), new AbortController().signal);
});
afterAll(() => session.close());

describe('bind', () => {
  it.each<[string, CellValue]>([
    ['INTEGER', null],
    ['BOOLEAN', true],
    ['INTEGER', 42],
    ['DOUBLE', 1.5],
    ['VARCHAR', "it's; -- not SQL"],
    ['BIGINT', { $t: 'bigint', v: '9007199254740993' }],
    ['HUGEINT', { $t: 'bigint', v: '-170141183460469231731687303715884105728' }],
    ['DECIMAL(10,4)', { $t: 'decimal', v: '123.4500' }],
    ['DATE', { $t: 'date', v: '2026-09-30' }],
    ['TIME', { $t: 'time', v: '13:45:00.123456' }],
    ['TIMESTAMP', { $t: 'timestamp', v: '2026-09-30 13:45:00.123', tz: false }],
    ['TIMESTAMPTZ', { $t: 'timestamp', v: '2026-09-30 13:45:00+00', tz: true }],
    ['INTERVAL', { $t: 'interval', v: '1 day 02:00:00' }],
    ['JSON', { $t: 'json', v: '{"a":1}' }],
    ['BLOB', { $t: 'bytes', base64: '3q2+7wA=' }],
  ])('round-trips a %s parameter', async (type, value) => {
    const { rows } = await run(session, `SELECT $1::${type}`, { params: [value] });
    expect(rows).toEqual([[value]]);
  });

  it('binds several, in order', async () => {
    const { rows } = await run(session, 'SELECT $2::VARCHAR, $1::INTEGER', { params: [7, 'x'] });
    expect(rows).toEqual([['x', 7]]);
  });

  it('refuses a count that does not match the placeholders', async () => {
    await expect(run(session, 'SELECT $1::INTEGER, $2::INTEGER', { params: [1] })).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
  });
});
