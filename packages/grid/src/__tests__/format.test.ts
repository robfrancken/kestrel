import type { CellKind, CellValue } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { formatCell, formatSize } from '../cells/format';

// WP 1.9 item 2 (DATA-10): every CellValue variant rendered faithfully, as text, alignment and a class.

const col = (kind: CellKind) => ({ kind });
const text = (value: CellValue | undefined, kind: CellKind = 'text') => formatCell(value, col(kind)).text;

describe('formatCell', () => {
  it('shows NULL as a badge with the nullText given, and an empty string as visibly empty', () => {
    const nul = formatCell(null, col('text'), { nullText: '(null)' });
    expect(nul).toMatchObject({ text: '(null)', className: 'is-null' });
    expect(formatCell(null, col('text')).text).toBe('NULL');
    const empty = formatCell('', col('text'));
    expect(empty.text).toBe('');
    expect(empty.className).toBe('is-empty');
    expect(empty.className).not.toBe(nul.className);
  });

  it('right-aligns numbers with tabular numerals', () => {
    expect(formatCell(42.5, col('number'))).toMatchObject({
      text: '42.5',
      align: 'right',
      className: 'is-number',
    });
    expect(text(-0.001, 'number')).toBe('-0.001');
    expect(text(1e21, 'number')).toBe('1e+21');
    expect(text(Number.NaN, 'number')).toBe('NaN');
  });

  it('shows bigint and decimal text exactly, never through Number', () => {
    const big = formatCell({ $t: 'bigint', v: '9007199254740993' }, col('bigint'));
    expect(big).toMatchObject({ text: '9007199254740993', align: 'right', className: 'is-number' });
    expect(text({ $t: 'decimal', v: '0.10000000000000000001' }, 'decimal')).toBe('0.10000000000000000001');
    expect(text({ $t: 'decimal', v: '123.4500' }, 'decimal')).toBe('123.4500');
    expect(formatCell({ $t: 'decimal', v: '1.50' }, col('decimal')).align).toBe('right');
  });

  it('right-aligns numeric text in a numeric column', () => {
    expect(formatCell('12', col('number')).align).toBe('right');
    expect(formatCell('12', col('text')).align).toBe('left');
  });

  it('shows booleans as true and false', () => {
    expect(formatCell(true, col('boolean'))).toMatchObject({ text: 'true', className: 'is-boolean' });
    expect(text(false, 'boolean')).toBe('false');
  });

  it('shows dates, times, timestamps and intervals as raw text', () => {
    expect(text({ $t: 'date', v: '2026-09-30' }, 'date')).toBe('2026-09-30');
    expect(text({ $t: 'time', v: '13:45:00.123456+02' }, 'time')).toBe('13:45:00.123456+02');
    expect(text({ $t: 'timestamp', v: '2026-09-30 13:45:00+00', tz: true }, 'timestamp')).toBe(
      '2026-09-30 13:45:00+00',
    );
    expect(text({ $t: 'interval', v: '1 day 02:00:00' }, 'interval')).toBe('1 day 02:00:00');
  });

  it('shows JSON as a compact one-line preview without reparsing it', () => {
    const json = formatCell(
      { $t: 'json', v: '{\n  "a": 1,\n  "b": [ 1, 2 ],\n  "s": "x  y\\n"\n}' },
      col('json'),
    );
    expect(json).toMatchObject({ text: '{"a":1,"b":[1,2],"s":"x  y\\n"}', className: 'is-json' });
    // A big number stays exact: the text is never parsed into JavaScript numbers.
    expect(text({ $t: 'json', v: '{"n": 12345678901234567890}' }, 'json')).toBe('{"n":12345678901234567890}');
    expect(text({ $t: 'json', v: '"a \\" b"' }, 'json')).toBe('"a \\" b"');
  });

  it('shows binary as leading hex bytes and a size', () => {
    expect(formatCell({ $t: 'binary', size: 1229, hex: '1f2a' }, col('binary'))).toMatchObject({
      text: '0x1f2a… (1.2 KB)',
      className: 'is-binary',
    });
    expect(text({ $t: 'binary', size: 2, hex: '1f2a' }, 'binary')).toBe('0x1f2a (2 B)');
    expect(text({ $t: 'binary', size: 3_000_000, hex: 'ab'.repeat(64) }, 'binary')).toBe(
      `0x${'ab'.repeat(8)}… (2.9 MB)`,
    );
    expect(text({ $t: 'bytes', base64: 'AQID' }, 'binary')).toBe('0x010203 (3 B)');
  });

  it('shows a large value as its preview plus its size', () => {
    expect(
      formatCell({ $t: 'large', kind: 'text', size: 300_000, preview: 'hello' }, col('text')),
    ).toMatchObject({
      text: 'hello… (293.0 KB)',
      className: 'is-large',
    });
    expect(text({ $t: 'large', kind: 'json', size: 2_000_000, preview: '{ "a": 1' }, 'json')).toBe(
      '{"a":1… (1.9 MB)',
    );
  });

  it('shows arrays in braces, nested arrays too', () => {
    expect(formatCell({ $t: 'array', v: [1, 2, 3] }, col('array'))).toMatchObject({
      text: '{1,2,3}',
      className: 'is-array',
    });
    expect(
      text(
        {
          $t: 'array',
          v: [
            { $t: 'array', v: [1, 2] },
            { $t: 'array', v: [3, null] },
          ],
        },
        'array',
      ),
    ).toBe('{{1,2},{3,NULL}}');
    expect(text({ $t: 'array', v: ['a', 'b c', '', 'x,y', 'say "hi"', true] }, 'array')).toBe(
      '{a,"b c","","x,y","say \\"hi\\"",true}',
    );
    expect(text({ $t: 'array', v: [{ $t: 'bigint', v: '9007199254740993' }] }, 'array')).toBe(
      '{9007199254740993}',
    );
    expect(text({ $t: 'array', v: [] }, 'array')).toBe('{}');
  });

  it('shows other values as their text', () => {
    expect(text({ $t: 'other', v: '(1,2)', typeName: 'point' }, 'other')).toBe('(1,2)');
  });

  it('keeps text on one line and bounds how much of it reaches the DOM', () => {
    expect(text('a\nb\r\nc')).toBe('a↵b↵c');
    const long = 'x'.repeat(5_000);
    const shown = text(long);
    expect(shown.length).toBeLessThanOrEqual(501);
    expect(shown.endsWith('…')).toBe(true);
    expect(formatCell(long, col('text'), { maxLength: 10 }).text).toBe(`${'x'.repeat(10)}…`);
  });

  it('shows a row that is still loading as nothing', () => {
    expect(formatCell(undefined, col('text'))).toMatchObject({ text: '', className: 'is-loading' });
  });
});

describe('formatSize', () => {
  it('uses binary units with one decimal', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(1023)).toBe('1023 B');
    expect(formatSize(1024)).toBe('1.0 KB');
    expect(formatSize(1229)).toBe('1.2 KB');
    expect(formatSize(5 * 1024 ** 3)).toBe('5.0 GB');
  });
});
