import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

import { describe, expect, it } from 'vitest';

// WP 5.3 plan §2.6: patches/tedious@20.3.8.patch makes tedious's value parser exact for decimal, numeric, money and
// smallmoney, keeps a datetimeoffset's offset, and loads @azure/identity only for an Entra credential. These tests
// read hand-built TDS value bytes through the patched parser itself.

const require = createRequire(import.meta.url);

interface Parsed {
  value: unknown;
  offset: number;
}
const valueParser = require('tedious/lib/value-parser') as {
  readValue(buf: Buffer, offset: number, metadata: object, options: object): Parsed;
};
const { NotEnoughDataError } = require('tedious/lib/token/helpers') as {
  NotEnoughDataError: new () => object;
};

const OPTIONS = { useUTC: true, lowerCaseGuids: false };

const read = (type: string, bytes: number[] | Buffer, more: object = {}): unknown =>
  valueParser.readValue(Buffer.from(bytes), 0, { type: { name: type }, ...more }, OPTIONS).value;

/** A DecimalN value: its length byte, its sign byte (1 positive), then the magnitude in `size` little-endian bytes. */
function decimalBytes(magnitude: bigint, negative: boolean, size: 4 | 8 | 12 | 16): Buffer {
  const out = Buffer.alloc(2 + size);
  out[0] = size + 1;
  out[1] = negative ? 0 : 1;
  let rest = magnitude;
  for (let i = 0; i < size; i++) {
    out[2 + i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

describe('the patched value parser', () => {
  it('reads decimal(38,18) exactly', () => {
    const bytes = decimalBytes(12345678901234567890123456789012345678n, true, 16);
    expect(read('DecimalN', bytes, { precision: 38, scale: 18 })).toBe(
      '-12345678901234567890.123456789012345678',
    );
  });

  it('reads each magnitude size, with the scale padded', () => {
    expect(read('NumericN', decimalBytes(150n, false, 4), { precision: 5, scale: 2 })).toBe('1.50');
    expect(read('DecimalN', decimalBytes(15n, true, 4), { precision: 5, scale: 4 })).toBe('-0.0015');
    expect(read('DecimalN', decimalBytes(2n ** 64n - 1n, false, 8), { precision: 19, scale: 0 })).toBe(
      '18446744073709551615',
    );
    expect(read('DecimalN', decimalBytes(2n ** 90n, false, 12), { precision: 28, scale: 3 })).toBe(
      '1237940039285380274899124.224',
    );
    expect(read('DecimalN', decimalBytes(0n, true, 4), { precision: 5, scale: 2 })).toBe('0.00');
  });

  it('reads money and smallmoney exactly, with four decimals', () => {
    const max = Buffer.from([8, 0xff, 0xff, 0xff, 0x7f, 0xff, 0xff, 0xff, 0xff]);
    expect(read('MoneyN', max)).toBe('922337203685477.5807');
    const min = Buffer.from([8, 0x00, 0x00, 0x00, 0x80, 0x00, 0x00, 0x00, 0x00]);
    expect(read('MoneyN', min)).toBe('-922337203685477.5808');
    const small = Buffer.alloc(5);
    small[0] = 4;
    small.writeInt32LE(-2147483648, 1);
    expect(read('MoneyN', small)).toBe('-214748.3648');
    const cents = Buffer.alloc(4);
    cents.writeInt32LE(12345, 0);
    expect(read('SmallMoney', cents)).toBe('1.2345');
  });

  it("keeps a datetimeoffset's offset, and its sub-millisecond part", () => {
    // datetimeoffset(7): 5 bytes of 100 ns ticks, 3 bytes of days since 0001-01-01, then the offset in minutes.
    const bytes = Buffer.alloc(11);
    bytes[0] = 10;
    bytes.writeUIntLE(123_456_789, 1, 5);
    bytes.writeUIntLE(730_119, 6, 3);
    bytes.writeInt16LE(-330, 9);
    const value = read('DateTimeOffset', bytes, { scale: 7 }) as Date & {
      offsetMinutes: number;
      nanosecondsDelta: number;
    };
    expect(value.toISOString()).toBe('2000-01-01T00:00:12.345Z');
    expect(value.offsetMinutes).toBe(-330);
    expect(value.nanosecondsDelta).toBeCloseTo(0.0006789, 10);
    expect(Object.keys(value)).toEqual([]);
  });

  it("keeps tedious's NotEnoughDataError for a short buffer", () => {
    const short = decimalBytes(1n, false, 16).subarray(0, 10);
    expect(() => read('DecimalN', short, { precision: 38, scale: 0 })).toThrow(NotEnoughDataError);
  });

  it('loads no Azure identity library with tedious', () => {
    // A fresh process, so no other test has loaded anything.
    const loaded = execFileSync(
      process.execPath,
      ['-e', "require('tedious'); console.log(JSON.stringify(Object.keys(require.cache)))"],
      { cwd: new URL('..', import.meta.url), encoding: 'utf8' },
    );
    const paths = (JSON.parse(loaded) as string[]).map((path) => path.replaceAll('\\', '/'));
    expect(paths.some((path) => path.includes('tedious'))).toBe(true);
    expect(paths.filter((path) => /@azure\/(identity|msal-)/.test(path))).toEqual([]);
    // Review of #436 (for PR 6, which ships what this loads): of Azure's packages only core-auth and the three it
    // loads, ts-http-runtime's internal util and no HTTP client, and no proxy agent.
    const azure = new Set(paths.flatMap((path) => /@azure\/([^/]+)\//.exec(path)?.[1] ?? []));
    expect([...azure].sort()).toEqual(['abort-controller', 'core-auth', 'core-util']);
    expect(paths.filter((path) => path.includes('/@azure/core-rest-pipeline/'))).toEqual([]);
    const runtime = paths.flatMap((path) => /@typespec\/ts-http-runtime\/(.+)$/.exec(path)?.[1] ?? []);
    expect(runtime).toContain('dist/commonjs/util/internal.js');
    expect(runtime.filter((file) => !/^dist\/commonjs\/(util\/[^/]+|env)\.js$/.test(file))).toEqual([]);
    expect(paths.filter((path) => /\/node_modules\/(agent-base|[^/]*-proxy-agent)\//.test(path))).toEqual([]);
  });
});
